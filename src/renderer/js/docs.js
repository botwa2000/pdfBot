// Open documents: loading files into DocModels, saving, exporting.
import * as PDFLib from '../vendor/pdf-lib/pdf-lib.esm.min.js';
import fontkit from '../vendor/fontkit/fontkit.mjs';
import { DocModel, PAGE_SIZES, displaySize } from './model.js';
import { loadPdf, pageInfos, outline, rasterizeForRedaction, preloadAssets, setSystemFonts, pageText, renderComposite, canvasToBytes } from './engine.js';
import { pageOcr, ocrRectToNative, recognize } from './ocr.js';
import { buildDocx, toParagraphs } from './docx.js';
import { buildPdf } from './exporter.js';
import { coverPng, dropDoc } from './thumbs.js';
import { api, ask, toast, busy, baseName } from './util.js';

export { PDFLib };

export const session = {
  docs: [],
  active: null,
  listeners: new Set(),
  fonts: [],
  settings: {},
};

export function onSession(fn) {
  session.listeners.add(fn);
  return () => session.listeners.delete(fn);
}
export function emitSession() {
  api.setDirty(session.docs.some((d) => d.dirty)).catch(() => {});
  for (const fn of session.listeners) fn();
}

export async function initFonts() {
  try {
    session.fonts = await api.fonts();
  } catch {
    session.fonts = [];
  }
  setSystemFonts(session.fonts);
}

/** Installed fonts for text the standard PDF fonts can't show, best first (symbols last). */
function unicodeFonts() {
  return ['segoe', 'arial', 'calibri', 'dejavu', 'liberation', 'macarial', 'segoesymbol'].filter((id) => session.fonts.some((f) => f.id === id));
}

const fontBytes = new Map();
function loadFont(id, style) {
  const k = `${id}/${style}`;
  if (!fontBytes.has(k)) fontBytes.set(k, api.font(id, style).catch(() => null));
  return fontBytes.get(k);
}

export function exportCtx(doc) {
  return {
    PDFLib,
    fontkit,
    assets: doc.assets,
    unicodeFont: unicodeFonts()[0] || null,
    unicodeFonts: unicodeFonts(),
    loadFont,
    rasterize: (page) => rasterizeForRedaction(doc, page),
  };
}

/** The finished PDF bytes of a document (or of some of its pages). */
export async function buildBytes(doc, opts = {}) {
  await preloadAssets(doc);
  const ctx = exportCtx(doc);
  try {
    return await buildPdf(doc, ctx, opts);
  } catch (e) {
    // A symbol font that can't be embedded must not stop the save: retry without it.
    if (!ctx.unicodeFonts.includes('segoesymbol')) throw e;
    console.warn('save failed, retrying without the symbol font:', e?.message || e);
    return buildPdf(doc, { ...ctx, unicodeFonts: ctx.unicodeFonts.filter((id) => id !== 'segoesymbol') }, opts);
  }
}

export function askPassword(name, wrong) {
  return ask({
    title: 'Password required',
    label: wrong ? 'That password is not right. Try again:' : `“${name}” is protected. Enter its password:`,
    type: 'password',
    ok: 'Open',
  }).then((v) => (v === null ? null : v));
}

/** Loads a PDF's bytes into a new document. */
export async function docFromPdf(bytes, { name = 'Untitled.pdf', fileId = null, readOnly = false } = {}) {
  const { pdf, password } = await loadPdf(bytes, { askPassword: (w) => askPassword(name, w) });
  const doc = new DocModel({ name, fileId, readOnly });
  const src = doc.addSource(bytes, { password, name });
  doc.sources.get(src).pdf = pdf;
  const infos = await pageInfos(pdf);
  doc.pages = infos.map((info, i) => DocModel.sourcePage(src, i, info));
  try {
    const m = await pdf.getMetadata();
    const info = m?.info || {};
    doc.meta = { title: info.Title || '', author: info.Author || '', subject: info.Subject || '', keywords: info.Keywords || '' };
  } catch {
    /* no metadata */
  }
  if (password) {
    doc.wasProtected = true;
    doc.security = { userPassword: password, ownerPassword: password, permissions: {} };
  }
  doc.originalOutline = await outline(pdf).catch(() => []);
  doc.fileSize = bytes.length;
  return doc;
}

/** Adds another PDF as a source and returns its page records (not yet inserted). */
export async function pagesFromPdf(doc, bytes, name) {
  const { pdf, password } = await loadPdf(bytes, { askPassword: (w) => askPassword(name, w) });
  const src = doc.addSource(bytes, { password, name });
  doc.sources.get(src).pdf = pdf;
  const infos = await pageInfos(pdf);
  return infos.map((info, i) => DocModel.sourcePage(src, i, info));
}

/** Decodes a PNG/JPEG and stores it as an asset of the document. */
export async function addImageAsset(doc, bytes, type) {
  const blob = new Blob([bytes], { type: type === 'png' ? 'image/png' : 'image/jpeg' });
  const bmp = await createImageBitmap(blob);
  const asset = { bytes, type, w: bmp.width, h: bmp.height, url: URL.createObjectURL(blob) };
  bmp.close();
  return doc.addAsset(asset);
}

/** Any picture (e.g. pasted or a WEBP) as PNG bytes. */
export async function imageToPng(blob) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close();
  const bytes = await canvasToBytes(c, 'image/png');
  c.width = 0;
  return bytes;
}

/**
 * One page per picture. fit: 'image' (page = picture size), or a PAGE_SIZES key (picture centred).
 * orientation: 'auto' | 'portrait' | 'landscape'; margin in points.
 */
export async function pagesFromImages(doc, images, { fit = 'image', orientation = 'auto', margin = 0 } = {}) {
  const pages = [];
  for (const img of images) {
    const asset = await addImageAsset(doc, img.bytes, img.type);
    const a = doc.assets.get(asset);
    let w;
    let hgt;
    if (fit === 'image' || !PAGE_SIZES[fit]) {
      // 96 dpi → points; keep huge scans within the PDF page size limit.
      const k = Math.min(0.75, 14400 / Math.max(a.w, a.h));
      w = a.w * k + margin * 2;
      hgt = a.h * k + margin * 2;
    } else {
      const s = PAGE_SIZES[fit];
      const land = orientation === 'landscape' || (orientation === 'auto' && a.w > a.h);
      w = land ? s.h : s.w;
      hgt = land ? s.w : s.h;
    }
    const p = DocModel.blankPage(w, hgt);
    const boxW = w - margin * 2;
    const boxH = hgt - margin * 2;
    const k = Math.min(boxW / a.w, boxH / a.h);
    const iw = a.w * k;
    const ih = a.h * k;
    p.objects.push({ id: `${p.id}i`, type: 'image', asset, x: (w - iw) / 2, y: (hgt - ih) / 2, w: iw, h: ih });
    p.fromImage = true;
    pages.push(p);
  }
  return pages;
}

/** Opens files the main process read for us (picker, drop, recent, command line). */
export async function openResults(results) {
  const opened = [];
  const images = [];
  for (const r of results || []) {
    if (r.error) {
      toast(`Couldn't open ${r.name}: ${r.error}`);
      continue;
    }
    if (r.kind === 'image') {
      images.push(r);
      continue;
    }
    const existing = r.id && session.docs.find((d) => d.fileId === r.id);
    if (existing) {
      opened.push(existing);
      continue;
    }
    try {
      const doc = await docFromPdf(r.bytes, { name: r.name, fileId: r.id || null, readOnly: !!r.readOnly });
      addDoc(doc);
      opened.push(doc);
      if (r.id) {
        api.updateRecent(r.id, { pages: doc.pages.length }).catch(() => {});
        refreshCover(doc);
      }
    } catch (e) {
      if (e.cancelled) continue;
      toast(`Couldn't open ${r.name}: ${friendly(e)}`);
    }
  }
  if (images.length) {
    const doc = new DocModel({ name: images.length === 1 ? `${baseName(images[0].name)}.pdf` : 'Pictures.pdf' });
    doc.pages = await pagesFromImages(doc, images, { fit: 'image' });
    doc.markUnsaved();
    addDoc(doc);
    opened.push(doc);
  }
  return opened;
}

export function friendly(e) {
  const m = String(e?.message || e || 'unknown error');
  if (/Invalid PDF|InvalidPDF|structure/i.test(m)) return 'the file is damaged or not a PDF';
  if (/password/i.test(m)) return 'wrong password';
  return m.length > 140 ? `${m.slice(0, 140)}…` : m;
}

export function addDoc(doc) {
  session.docs.push(doc);
  doc.on(() => emitSession());
  emitSession();
}

export async function closeDoc(doc) {
  const i = session.docs.indexOf(doc);
  if (i < 0) return;
  session.docs.splice(i, 1);
  for (const s of doc.sources.values()) {
    try {
      await s.pdf?.loadingTask?.destroy();
    } catch {
      /* ignore */
    }
  }
  for (const a of doc.assets.values()) if (a.url) URL.revokeObjectURL(a.url);
  dropDoc(doc);
  if (session.active === doc) session.active = null;
  emitSession();
}

export async function refreshCover(doc) {
  if (!doc.fileId) return;
  try {
    const png = await coverPng(doc);
    if (png) await api.setThumb(doc.fileId, png);
  } catch {
    /* cosmetic */
  }
}

function hasRedactions(doc) {
  return doc.pages.some((p) => p.objects.some((o) => o.type === 'redact'));
}

/** Save over the original file (or ask where, for new documents). */
export async function saveDoc(doc) {
  if (!doc.fileId || doc.readOnly) return saveDocAs(doc);
  const bytes = await busy(hasRedactions(doc) ? 'Saving and redacting…' : 'Saving…', () => buildBytes(doc));
  const r = await api.save(doc.fileId, bytes);
  if (r?.error) {
    toast(`Couldn't save: ${r.error}`);
    return false;
  }
  doc.markSaved();
  doc.fileSize = r.size;
  toast(`Saved ${doc.name}`);
  api.updateRecent(doc.fileId, { pages: doc.pages.length }).catch(() => {});
  refreshCover(doc);
  emitSession();
  return true;
}

export async function saveDocAs(doc, { copy = false, opts = {} } = {}) {
  const bytes = await busy('Preparing…', () => buildBytes(doc, opts));
  const r = await api.saveAs(bytes, doc.name);
  if (!r) return false;
  if (!copy) {
    doc.fileId = r.id;
    doc.name = r.name;
    doc.readOnly = false;
    doc.markSaved();
    doc.fileSize = r.size;
    refreshCover(doc);
  } else {
    api.updateRecent(r.id, { pages: opts.pageIds?.length || doc.pages.length }).catch(() => {});
  }
  toast(`Saved ${r.name}`);
  emitSession();
  return true;
}

/** Every page as a picture into a folder. */
export async function exportImages(doc, { format = 'png', dpi = 150, pageIds = null } = {}) {
  const pages = pageIds ? doc.pages.filter((p) => pageIds.includes(p.id)) : doc.pages;
  const files = await busy('Rendering pages…', async (progress) => {
    const out = [];
    const pad = String(doc.pages.length).length;
    for (let i = 0; i < pages.length; i++) {
      const c = await renderComposite(doc, pages[i], dpi / 72, { priority: 5, dpr: 1 });
      const bytes = await canvasToBytes(c, format === 'png' ? 'image/png' : 'image/jpeg', 0.92);
      c.width = 0;
      out.push({ name: `${baseName(doc.name)} - page ${String(doc.pages.indexOf(pages[i]) + 1).padStart(pad, '0')}.${format}`, bytes });
      progress(i + 1, pages.length);
    }
    return out;
  });
  const r = await api.saveMany(files, 'Save pictures to folder');
  if (r) toast(`Saved ${r.count} picture${r.count === 1 ? '' : 's'}`, { action: { label: 'Show folder', run: () => api.showDir(r.dir) } });
}

/**
 * The text a reader sees on a page: the PDF's own text and recognized (OCR) text, minus
 * anything under redaction, whiteout or edited lines, plus text the user added.
 */
export async function visibleLines(doc, p) {
  const hidden = p.objects.filter((o) => o.type === 'redact' || o.type === 'whiteout' || (o.type === 'text' && o.cover)).map((o) => (o.type === 'text' ? o.cover : o));
  const shown = (b) => !hidden.some((r) => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y);
  const own = p.src ? (await pageText(doc.sources.get(p.src), p.index).catch(() => [])).filter(shown) : [];
  const r = pageOcr(doc, p);
  const ocr = r ? r.lines.filter((l) => shown(ocrRectToNative(p, r, l))) : [];
  const added = p.objects.filter((o) => o.type === 'text' && o.text?.trim()).map((o) => ({
    str: o.text, x: o.x, y: o.y, w: o.w, h: o.h, base: o.y + (o.size || 12), size: o.size || 12, bold: !!o.bold, italic: !!o.italic, solo: true,
  }));
  return [...own, ...ocr, ...added];
}

/** All text of the document as a .txt file. */
export async function exportText(doc) {
  const text = await busy('Reading text…', async (progress) => {
    const parts = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const paras = toParagraphs(await visibleLines(doc, doc.pages[i]));
      parts.push(`--- Page ${i + 1} ---\n${paras.map((q) => q.text).join('\n\n')}`);
      progress(i + 1, doc.pages.length);
    }
    return parts.join('\n\n');
  });
  const bytes = new TextEncoder().encode(text.replace(/\n/g, '\r\n'));
  const r = await api.exportFile(bytes.length ? bytes : new Uint8Array([32]), `${baseName(doc.name)}.txt`, 'txt');
  if (r) toast(`Saved ${r.name}`);
}

/** The document as an editable Word file. Pages without text are added as pictures. */
export async function exportWord(doc, { max = Infinity } = {}) {
  const count = Math.min(doc.pages.length, max);
  const { bytes, scans } = await busy('Creating Word document…', async (progress) => {
    const pages = [];
    let pics = 0;
    for (let i = 0; i < count; i++) {
      const p = doc.pages[i];
      const paragraphs = toParagraphs(await visibleLines(doc, p));
      const ds = displaySize(p);
      let image = null;
      if (!paragraphs.length) {
        const c = await renderComposite(doc, p, 150 / 72, { priority: 5, dpr: 1 });
        if (c) {
          image = { bytes: await canvasToBytes(c, 'image/jpeg', 0.85), type: 'jpg' };
          c.width = 0;
          pics++;
        }
      }
      pages.push({ w: ds.w, h: ds.h, paragraphs, image });
      progress(i + 1, count);
    }
    return { bytes: await buildDocx(pages, { title: doc.meta.title || baseName(doc.name) }), scans: pics };
  });
  const r = await api.exportFile(bytes, `${baseName(doc.name)}.docx`, 'docx');
  if (!r) return;
  if (scans) toast(`Saved ${r.name}. ${scans === 1 ? '1 page has' : `${scans} pages have`} no text and became pictures — use Recognize text (OCR) first to get editable text.`, { ms: 8000 });
  else toast(`Saved ${r.name}`);
}

/** Runs OCR on some pages of a document and keeps the result. Returns the number of pages read. */
export async function recognizeDoc(doc, pages, langs) {
  const results = await busy('Recognizing text…', (progress, isCancelled) => recognize(doc, pages, langs, {
    isCancelled,
    progress: (done, total) => progress(done, total, `Page ${Math.min(total, Math.floor(done) + 1)} of ${total}`),
  }), { cancel: true });
  if (results.size) doc.addOcr(results);
  return results.size;
}

/** Pages that have no text of their own (scans). */
export async function pagesWithoutText(doc, pages) {
  const out = [];
  for (const p of pages) {
    const own = p.src ? await pageText(doc.sources.get(p.src), p.index).catch(() => []) : [];
    if (own.length < 2) out.push(p);
  }
  return out;
}

/** Prints: renders each page (as shown, with edits) and hands the pictures to the system dialog. */
export async function printDoc(doc, pageIds = null) {
  const pages = pageIds ? doc.pages.filter((p) => pageIds.includes(p.id)) : doc.pages;
  const jpegs = await busy('Preparing to print…', async (progress) => {
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      const c = await renderComposite(doc, pages[i], 200 / 72, { priority: 5, dpr: 1 });
      out.push(await canvasToBytes(c, 'image/jpeg', 0.92));
      c.width = 0;
      progress(i + 1, pages.length);
    }
    return out;
  });
  const r = await api.print(jpegs);
  if (!r.printed && r.reason && !/cancel/i.test(r.reason)) toast(`Printing failed: ${r.reason}`);
}

/** Re-opens finished bytes as a new, unsaved document (used by Merge, Compress …). */
export async function docFromBytes(bytes, name) {
  const doc = await docFromPdf(bytes, { name });
  doc.markUnsaved();
  addDoc(doc);
  return doc;
}

/**
 * "Smallest file": every page becomes a JPEG picture at `dpi`. Text can no longer be selected.
 */
export async function rasterizeDoc(doc, { dpi = 110, quality = 0.7 } = {}, progress = () => {}) {
  const out = await PDFLib.PDFDocument.create();
  for (let i = 0; i < doc.pages.length; i++) {
    const p = doc.pages[i];
    const c = await renderComposite(doc, p, dpi / 72, { priority: 5, dpr: 1 });
    const bytes = await canvasToBytes(c, 'image/jpeg', quality);
    const img = await out.embedJpg(bytes);
    const { w, h: hh } = displaySize(p);
    const page = out.addPage([w, hh]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: hh });
    c.width = 0;
    progress(i + 1, doc.pages.length);
  }
  out.setProducer('BoniPDF');
  out.setTitle(doc.meta.title || '');
  return out.save({ useObjectStreams: true });
}

