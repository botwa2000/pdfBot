// Builds the finished PDF from a DocModel with pdf-lib. Runs in the window (sandboxed) and in
// the unit tests (Node). Libraries come in through `ctx` so this file has no imports:
//   ctx = { PDFLib, fontkit, loadFont(id, style) → bytes|null, unicodeFont: id|null,
//           unicodeFonts: [id] (fallbacks tried in order, e.g. a symbol font last),
//           rasterize(page) → { bytes (JPEG), w, h } for redacted pages }
import { pageRotation, displaySize, displayToNative, parseRanges, ocrKey } from './model.js';
import { removeGlyphs } from './textedit.js';

const STD = {
  helv: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  courier: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};
// Ascent/descent (per 1pt) of the fonts the editor shows for the standard PDF fonts
// (Arial, Times New Roman, Courier New), so text lands where it was on screen.
const STD_METRICS = { helv: [0.905, 0.212], times: [0.891, 0.216], courier: [0.833, 0.3] };
const STYLES = ['regular', 'bold', 'italic', 'boldItalic'];

export const LINE_HEIGHT = 1.25;

export function hexToRgb(hex, PDFLib) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0;
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Replaces {page}, {pages}, {date}, {title}, {file} in header/footer text. */
export function fillTokens(text, { n, total, title, file, date }) {
  return String(text || '')
    .replace(/\{page\}/gi, String(n))
    .replace(/\{pages\}/gi, String(total))
    .replace(/\{date\}/gi, date)
    .replace(/\{title\}/gi, title || file || '')
    .replace(/\{file\}/gi, file || '');
}

class Fonts {
  constructor(out, ctx) {
    this.out = out;
    this.ctx = ctx;
    this.cache = new Map();
    this.registered = false;
  }

  /** Returns { font, asc, desc, text } — `text` may have characters the font can't show replaced. */
  async get(key, bold, italic, text) {
    const style = STYLES[(bold ? 1 : 0) + (italic ? 2 : 0)];
    let f = await this.load(key || 'helv', style);
    if (!canEncode(f.font, text)) {
      // Characters outside the standard PDF fonts (Greek, Cyrillic, CJK, emoji…): use a system font.
      let found = null;
      for (const id of this.ctx.unicodeFonts || (this.ctx.unicodeFont ? [this.ctx.unicodeFont] : [])) {
        const u = await this.load(id, style);
        if (canEncode(u.font, text)) {
          found = u;
          break;
        }
      }
      if (found) f = found;
      else return { ...f, text: sanitize(f.font, text) };
    }
    return { ...f, text };
  }

  async load(key, style) {
    const id = `${key}/${style}`;
    if (this.cache.has(id)) return this.cache.get(id);
    const { PDFLib } = this.ctx;
    let entry = null;
    if (STD[key]) {
      const font = await this.out.embedFont(PDFLib.StandardFonts[STD[key][STYLES.indexOf(style)]]);
      entry = { font, asc: STD_METRICS[key][0], desc: STD_METRICS[key][1] };
    } else {
      const bytes = this.ctx.loadFont ? await this.ctx.loadFont(key, style) : null;
      if (bytes && this.ctx.fontkit) {
        if (!this.registered) {
          this.out.registerFontkit(this.ctx.fontkit);
          this.registered = true;
        }
        // Subsetting keeps files small; a font fontkit can't subset is embedded whole.
        let subset = true;
        try {
          // Try it on a scratch document first: a failure would otherwise only show when saving.
          const probe = await PDFLib.PDFDocument.create();
          probe.registerFontkit(this.ctx.fontkit);
          const f = await probe.embedFont(bytes, { subset: true });
          f.encodeText('Aa1');
          await f.embed();
        } catch {
          subset = false;
        }
        const font = await this.out.embedFont(bytes, { subset });
        const asc = font.heightAtSize(1, { descender: false });
        const desc = Math.max(0, font.heightAtSize(1) - asc);
        entry = { font, asc: asc || 0.9, desc: desc || 0.22 };
      } else {
        entry = await this.load('helv', style);
      }
    }
    this.cache.set(id, entry);
    return entry;
  }
}

// Characters each font really has. (Encoding alone can't tell: pdf-lib quietly turns
// characters a standard font lacks into "?".)
const charsets = new WeakMap();
function canEncode(font, text) {
  if (!charsets.has(font)) {
    let set = null;
    try {
      set = new Set(font.getCharacterSet());
    } catch {
      /* unknown: fall back to trying */
    }
    charsets.set(font, set);
  }
  const set = charsets.get(font);
  const t = text.replace(/\n/g, '');
  if (!set) {
    try {
      font.encodeText(t);
      return true;
    } catch {
      return false;
    }
  }
  for (const ch of t) if (!set.has(ch.codePointAt(0))) return false;
  return true;
}

function sanitize(font, text) {
  let out = '';
  for (const ch of text) out += ch === '\n' || canEncode(font, ch) ? ch : '?';
  return out;
}

const toPdf = (page, x, y) => ({ x: page.view[0] + x, y: page.view[3] - y });

/**
 * For objects that keep their own orientation (text, pictures, stamps): maps a point in the
 * object's upright content box (u right, v down) to PDF coordinates.
 */
function mapper(page, o, PDFLib) {
  const R = ((o.orient || 0) % 360 + 360) % 360;
  const rad = (R * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  const swap = R === 90 || R === 270;
  const cw = swap ? o.h : o.w;
  const ch = swap ? o.w : o.h;
  const cx = o.x + o.w / 2;
  const cy = o.y + o.h / 2;
  return {
    cw,
    ch,
    rotate: PDFLib.degrees(R),
    map(u, v) {
      const du = u - cw / 2;
      const dv = v - ch / 2;
      return toPdf(page, cx + du * cos + dv * sin, cy - du * sin + dv * cos);
    },
  };
}

/** Smooth SVG path through freehand points (quadratic curves through midpoints). */
export function inkPath(points) {
  if (!points.length) return '';
  const f = (n) => Math.round(n * 100) / 100;
  if (points.length < 3) return `M ${f(points[0][0])} ${f(points[0][1])} ` + points.slice(1).map(([x, y]) => `L ${f(x)} ${f(y)}`).join(' ') + (points.length === 1 ? ` L ${f(points[0][0] + 0.01)} ${f(points[0][1])}` : '');
  let d = `M ${f(points[0][0])} ${f(points[0][1])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += ` Q ${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${f(last[0])} ${f(last[1])}`;
}

export function arrowHead(o) {
  const a = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
  const L = Math.max(9, (o.width || 2) * 4);
  const spread = 0.42;
  return {
    tip: [o.x2, o.y2],
    p1: [o.x2 - L * Math.cos(a - spread), o.y2 - L * Math.sin(a - spread)],
    p2: [o.x2 - L * Math.cos(a + spread), o.y2 - L * Math.sin(a + spread)],
    lineEnd: [o.x2 - L * 0.8 * Math.cos(a), o.y2 - L * 0.8 * Math.sin(a)],
  };
}

/**
 * Builds the PDF and returns its bytes.
 * opts.pageIds: only these pages, in this order (extract / split). Default: all pages.
 * opts.security: false to drop password protection (e.g. "Save a copy without password").
 */
export async function buildPdf(doc, ctx, opts = {}) {
  const { PDFLib } = ctx;
  const { PDFDocument, PDFPage, PDFName, PDFRef, PDFDict, PDFArray, PDFNull, PDFHexString, PDFString, BlendMode, LineCapStyle } = PDFLib;
  const pages = opts.pageIds ? opts.pageIds.map((id) => doc.page(id)).filter(Boolean) : doc.pages;
  if (!pages.length) throw new Error('The document has no pages');

  // 1. Start from the original file (keeps its forms, links, bookmarks, metadata, tags).
  const loaded = new Map();
  const loadSrc = async (srcId) => {
    if (loaded.has(srcId)) return loaded.get(srcId);
    const s = doc.sources.get(srcId);
    let d;
    try {
      d = await PDFDocument.load(s.bytes, { updateMetadata: false, ...(s.password ? { password: s.password } : {}) });
    } catch (e) {
      if (!/encrypt/i.test(e.message)) throw e;
      d = await PDFDocument.load(s.bytes, { updateMetadata: false, password: s.password || '' });
    }
    loaded.set(srcId, d);
    return d;
  };
  const usesBase = doc.baseSrc && pages.some((p) => p.src === doc.baseSrc);
  const out = usesBase ? await loadSrc(doc.baseSrc) : await PDFDocument.create();
  const fonts = new Fonts(out, ctx);
  const originalRefs = out.getPages().map((p) => p.ref);

  // 2. Form values go into the original's form before pages move around.
  if (usesBase) await fillForms(out, doc, ctx, fonts);

  // 3. Assemble pages in order.
  const used = new Set();
  const final = [];
  for (const p of pages) {
    let page;
    if (!p.src) {
      page = PDFPage.create(out);
      page.setSize(p.w, p.h);
    } else if (p.src === doc.baseSrc && usesBase && !used.has(p.index)) {
      used.add(p.index);
      page = out.getPage(p.index);
    } else {
      const src = p.src === doc.baseSrc && usesBase ? out : await loadSrc(p.src);
      [page] = await out.copyPages(src, [p.index]);
    }
    final.push({ model: p, page });
  }

  // 4. True redaction: pages with redaction boxes are replaced by a picture of the page with
  //    the boxes burned in, so the text underneath is gone from the file (not just covered).
  const replaced = new Map(); // old page ref → new page ref
  const redactedPages = new Set();
  let redacted = false;
  for (const f of final) {
    if (!f.model.objects.some((o) => o.type === 'redact')) continue;
    if (!ctx.rasterize) throw new Error('Redaction is not available here');
    const r = await ctx.rasterize(f.model);
    const img = await out.embedJpg(r.bytes);
    const np = PDFPage.create(out);
    const [x0, y0] = f.model.view;
    np.setMediaBox(x0, y0, f.model.w, f.model.h);
    np.drawImage(img, { x: x0, y: y0, width: f.model.w, height: f.model.h });
    replaced.set(f.page.ref, np.ref);
    f.page = np;
    redactedPages.add(np);
    redacted = true;
  }

  // 5. Put the page tree in the new order.
  // (removePage() also unregisters the page object; pages that stay are registered again.)
  for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  for (const f of final) {
    if (!out.context.lookup(f.page.ref)) out.context.assign(f.page.ref, f.page.node);
    out.addPage(f.page);
  }

  // 6. Draw everything the user added.
  const total = final.length;
  const date = new Date().toLocaleDateString();
  const pageRefs = new Map(final.map((f) => [f.model.id, f.page.ref]));
  const wmPages = doc.watermark ? new Set(parseRanges(doc.watermark.pages || 'all', total) || []) : null;
  const hfPages = doc.headerFooter ? new Set(parseRanges(doc.headerFooter.pages || 'all', total) || []) : null;
  for (let i = 0; i < final.length; i++) {
    const { model: p, page } = final[i];
    page.setRotation(PDFLib.degrees(pageRotation(p)));
    // Edited lines: take the original glyphs out of the page content for real. Only where that
    // fails (text inside form XObjects, unusual fonts) is the old line covered instead.
    const removed = new Set();
    const covers = redactedPages.has(page) ? [] : p.objects.filter((o) => o.type === 'text' && o.cover);
    if (covers.length) {
      const rects = covers.map(({ cover: c }) => {
        const a = toPdf(p, c.x, c.y + c.h);
        return { x0: a.x, y0: a.y, x1: a.x + c.w, y1: a.y + c.h };
      });
      let counts = [];
      try {
        counts = removeGlyphs(out, page, rects, PDFLib);
      } catch (e) {
        counts = [];
        if (typeof console !== 'undefined') console.warn('text removal failed', e);
      }
      covers.forEach((o, k) => counts[k] > 0 && removed.add(o.id));
    }
    // Recognized text of scanned pages goes in as invisible text, so the file is searchable.
    const ocr = doc.ocr?.get(ocrKey(p));
    if (ocr) await drawOcrText(page, p, ocr, ctx, fonts);
    for (const o of p.objects) await drawObject(out, page, p, o, ctx, fonts, { PDFName, PDFHexString, PDFString, BlendMode, LineCapStyle, removed, pageRefs });
    if (doc.watermark && wmPages.has(i)) await drawWatermark(page, p, doc.watermark, ctx, fonts);
    if (doc.headerFooter && hfPages.has(i)) await drawHeaderFooter(page, p, doc.headerFooter, ctx, fonts, { n: i + (doc.headerFooter.start || 1), total: total + (doc.headerFooter.start || 1) - 1, title: doc.meta.title, file: doc.name, date });
    if (p.crop) {
      const c = p.crop;
      const pt = toPdf(p, c.x, c.y + c.h);
      page.setCropBox(pt.x, pt.y, c.w, c.h);
    }
  }

  // 7. Links, bookmarks and form fields must not keep removed (or redacted) pages alive.
  const finalRefs = new Set(final.map((f) => f.page.ref));
  const gone = originalRefs.filter((r) => !finalRefs.has(r) && !replaced.has(r));
  rewriteRefs(out, PDFLib, new Map([...gone.map((r) => [r, PDFNull]), ...replaced]));
  pruneFormFields(out, PDFLib, finalRefs);
  if (redacted) {
    // Tagged-PDF structure can carry the removed text (ActualText, Alt): drop it.
    out.catalog.delete(PDFName.of('StructTreeRoot'));
    out.catalog.delete(PDFName.of('MarkInfo'));
  }

  // 8. Bookmarks edited in BoniPDF replace the original outline.
  if (doc.bookmarks) writeOutline(out, PDFLib, doc.bookmarks, new Map(final.map((f) => [f.model.id, f.page.ref])));
  else if (!usesBase) out.catalog.delete(PDFName.of('Outlines'));

  if (opts.flatten || doc.flattenForms) {
    try {
      out.getForm().flatten();
    } catch {
      /* no form */
    }
  }

  // 9. Document properties.
  const m = doc.meta || {};
  if (m.title !== undefined) out.setTitle(m.title || '', { showInWindowTitleBar: !!m.title });
  if (m.author !== undefined) out.setAuthor(m.author || '');
  if (m.subject !== undefined) out.setSubject(m.subject || '');
  if (m.keywords !== undefined) out.setKeywords(String(m.keywords || '').split(/[,;]\s*/).filter(Boolean));
  out.setProducer('BoniPDF');
  if (!usesBase) out.setCreator('BoniPDF');
  out.setModificationDate(new Date());

  // 10. Drop everything no longer used (deleted pages, old content), then protect and save.
  collectGarbage(out, PDFLib);
  const security = opts.security === false ? null : doc.security;
  if (security && (security.userPassword || security.ownerPassword)) {
    out.encrypt({
      userPassword: security.userPassword || '',
      ownerPassword: security.ownerPassword || security.userPassword,
      permissions: security.permissions || {},
      algorithm: 'AES-256',
    });
  }
  return out.save({ useObjectStreams: opts.objectStreams !== false });
}

async function fillForms(out, doc, ctx, fonts) {
  const { PDFLib } = ctx;
  const names = Object.keys(doc.forms || {});
  if (!names.length) return;
  let form;
  try {
    form = out.getForm();
  } catch {
    return;
  }
  let needsUnicode = false;
  for (const name of names) {
    const value = doc.forms[name];
    const f = form.getFieldMaybe(name);
    if (!f) continue;
    try {
      if (f instanceof PDFLib.PDFTextField) {
        const s = String(value ?? '');
        if (/[^\x00-\xff]/.test(s)) needsUnicode = true;
        f.setText(s);
      } else if (f instanceof PDFLib.PDFCheckBox) {
        if (value) f.check();
        else f.uncheck();
      } else if (f instanceof PDFLib.PDFRadioGroup) {
        if (value) f.select(String(value));
        else f.clear();
      } else if (f instanceof PDFLib.PDFDropdown) {
        if (value) f.select(String(value));
        else f.clear();
      } else if (f instanceof PDFLib.PDFOptionList) {
        if (value) f.select(Array.isArray(value) ? value : String(value));
        else f.clear();
      }
    } catch (e) {
      console.warn('form field', name, e.message);
    }
  }
  if (needsUnicode && ctx.unicodeFont) {
    const { font } = await fonts.load(ctx.unicodeFont, 'regular');
    try {
      form.updateFieldAppearances(font);
    } catch {
      /* keep defaults */
    }
  }
}

async function drawObject(out, page, p, o, ctx, fonts, L) {
  const { PDFLib } = ctx;
  const color = (c) => hexToRgb(c, PDFLib);
  const op = o.opacity ?? 1;
  switch (o.type) {
    case 'text': {
      if (o.cover && !L.removed?.has(o.id)) {
        const c = o.cover;
        const pt = toPdf(p, c.x, c.y + c.h);
        page.drawRectangle({ x: pt.x, y: pt.y, width: c.w, height: c.h, color: color(c.color || '#ffffff') });
      }
      const mp = mapper(p, o, PDFLib);
      if (o.bg) {
        const b = mp.map(0, mp.ch);
        page.drawRectangle({ x: b.x, y: b.y, width: mp.cw, height: mp.ch, color: color(o.bg), opacity: op, rotate: mp.rotate });
      }
      const f = await fonts.get(o.font, o.bold, o.italic, o.text || '');
      const size = o.size || 12;
      const lh = (o.lh || LINE_HEIGHT) * size;
      const half = (lh - (f.asc + f.desc) * size) / 2;
      const lines = f.text.split('\n');
      lines.forEach((line, i) => {
        if (!line) return;
        const w = f.font.widthOfTextAtSize(line, size);
        const u = o.align === 'center' ? (mp.cw - w) / 2 : o.align === 'right' ? mp.cw - w : 0;
        const v = i * lh + half + f.asc * size;
        const pt = mp.map(u, v);
        page.drawText(line, { x: pt.x, y: pt.y, size, font: f.font, color: color(o.color || '#000000'), opacity: op, rotate: mp.rotate });
        if (o.underline) {
          const a = mp.map(u, v + size * 0.12);
          const b = mp.map(u + w, v + size * 0.12);
          page.drawLine({ start: a, end: b, thickness: Math.max(0.6, size * 0.06), color: color(o.color || '#000000'), opacity: op });
        }
      });
      break;
    }
    case 'highlight':
      for (const r of o.rects) {
        const pt = toPdf(p, r.x, r.y + r.h);
        page.drawRectangle({ x: pt.x, y: pt.y, width: r.w, height: r.h, color: color(o.color), opacity: o.opacity ?? 0.4, blendMode: L.BlendMode.Multiply });
      }
      break;
    case 'underline':
    case 'strike':
      for (const r of o.rects) {
        const t = Math.max(0.8, r.h * 0.07);
        const y = o.type === 'underline' ? r.y + r.h - t / 2 : r.y + r.h * 0.55;
        page.drawLine({ start: toPdf(p, r.x, y), end: toPdf(p, r.x + r.w, y), thickness: t, color: color(o.color), opacity: op });
      }
      break;
    case 'rect':
    case 'whiteout': {
      const pt = toPdf(p, o.x, o.y + o.h);
      const fill = o.type === 'whiteout' ? o.fill || '#ffffff' : o.fill;
      const sw = o.type === 'whiteout' ? 0 : o.width ?? 2;
      page.drawRectangle({
        x: pt.x, y: pt.y, width: o.w, height: o.h,
        ...(fill ? { color: color(fill), opacity: op } : {}),
        ...(sw > 0 && o.stroke ? { borderColor: color(o.stroke), borderWidth: sw, borderOpacity: op } : {}),
      });
      break;
    }
    case 'ellipse': {
      const c = toPdf(p, o.x + o.w / 2, o.y + o.h / 2);
      const sw = o.width ?? 2;
      page.drawEllipse({
        x: c.x, y: c.y, xScale: o.w / 2, yScale: o.h / 2,
        ...(o.fill ? { color: color(o.fill), opacity: op } : {}),
        ...(sw > 0 && o.stroke ? { borderColor: color(o.stroke), borderWidth: sw, borderOpacity: op } : {}),
      });
      break;
    }
    case 'line':
    case 'arrow': {
      let end = [o.x2, o.y2];
      if (o.type === 'arrow') {
        const h = arrowHead(o);
        end = h.lineEnd;
        page.drawSvgPath(`M ${h.tip[0]} ${h.tip[1]} L ${h.p1[0]} ${h.p1[1]} L ${h.p2[0]} ${h.p2[1]} Z`, { x: p.view[0], y: p.view[3], color: color(o.stroke), opacity: op });
      }
      page.drawLine({ start: toPdf(p, o.x1, o.y1), end: toPdf(p, end[0], end[1]), thickness: o.width ?? 2, color: color(o.stroke), opacity: op, lineCap: L.LineCapStyle.Round });
      break;
    }
    case 'ink':
      for (const s of o.paths) {
        page.drawSvgPath(inkPath(s), { x: p.view[0], y: p.view[3], borderColor: color(o.stroke), borderWidth: o.width ?? 2, borderOpacity: op, borderLineCap: L.LineCapStyle.Round });
      }
      break;
    case 'image': {
      const a = ctx.assets?.get(o.asset) || null;
      if (!a) break;
      const key = `img:${o.asset}`;
      if (!fonts.cache.has(key)) fonts.cache.set(key, a.type === 'png' ? await out.embedPng(a.bytes) : await out.embedJpg(a.bytes));
      const img = fonts.cache.get(key);
      const mp = mapper(p, o, PDFLib);
      const pt = mp.map(0, mp.ch);
      page.drawImage(img, { x: pt.x, y: pt.y, width: mp.cw, height: mp.ch, rotate: mp.rotate, opacity: op });
      break;
    }
    case 'stamp': {
      const mp = mapper(p, o, PDFLib);
      const bw = Math.max(1.5, Math.min(mp.ch * 0.06, 3));
      const b = mp.map(bw / 2, mp.ch - bw / 2);
      page.drawRectangle({ x: b.x, y: b.y, width: mp.cw - bw, height: mp.ch - bw, borderColor: color(o.color), borderWidth: bw, opacity: 0, borderOpacity: op, rotate: mp.rotate });
      const hasSub = !!o.sub;
      const main = await fonts.get('helv', true, false, o.text || '');
      let size = (hasSub ? mp.ch * 0.42 : mp.ch * 0.52);
      const w1 = main.font.widthOfTextAtSize(main.text, 1);
      size = Math.min(size, (mp.cw - bw * 6) / Math.max(w1, 0.01));
      const tw = main.font.widthOfTextAtSize(main.text, size);
      const capTop = hasSub ? mp.ch * 0.18 : (mp.ch - size * 0.72) / 2;
      const pt = mp.map((mp.cw - tw) / 2, capTop + size * 0.72);
      page.drawText(main.text, { x: pt.x, y: pt.y, size, font: main.font, color: color(o.color), opacity: op, rotate: mp.rotate });
      if (hasSub) {
        const sub = await fonts.get('helv', false, false, o.sub);
        let ss = mp.ch * 0.2;
        ss = Math.min(ss, (mp.cw - bw * 6) / Math.max(sub.font.widthOfTextAtSize(sub.text, 1), 0.01));
        const sw = sub.font.widthOfTextAtSize(sub.text, ss);
        const sp = mp.map((mp.cw - sw) / 2, mp.ch * 0.8);
        page.drawText(sub.text, { x: sp.x, y: sp.y, size: ss, font: sub.font, color: color(o.color), opacity: op, rotate: mp.rotate });
      }
      break;
    }
    case 'note': {
      // A real PDF comment (sticky note) that other PDF readers show and can reply to.
      const a = toPdf(p, o.x, o.y + 22);
      const rgb = hexToRgb(o.color || '#f5c400', PDFLib);
      const annot = out.context.obj({
        Type: 'Annot',
        Subtype: 'Text',
        Rect: [a.x, a.y, a.x + 22, a.y + 22],
        Contents: L.PDFHexString.fromText(o.text || ''),
        T: L.PDFHexString.fromText(o.author || ''),
        Name: 'Comment',
        C: [rgb.red, rgb.green, rgb.blue],
        F: 4,
        Open: false,
        M: L.PDFString.fromDate(new Date(o.date || Date.now())),
      });
      page.node.addAnnot(out.context.register(annot));
      break;
    }
    case 'link': {
      // A real link: a web address, or a page of this document.
      const a = toPdf(p, o.x, o.y + o.h);
      const entry = { Type: 'Annot', Subtype: 'Link', Rect: [a.x, a.y, a.x + o.w, a.y + o.h], Border: [0, 0, 0], F: 4 };
      if (o.url) {
        entry.A = out.context.obj({ Type: 'Action', S: 'URI', URI: L.PDFString.of(safeUri(o.url)) });
      } else {
        const ref = L.pageRefs?.get(o.target);
        if (!ref) break; // the target page was deleted
        entry.Dest = [ref, 'Fit'];
      }
      page.node.addAnnot(out.context.register(out.context.obj(entry)));
      break;
    }
    case 'redact':
      break; // burned into the page picture (step 4)
    default:
      break;
  }
}

/** Web addresses are written as ASCII (international characters percent-encoded). */
export function safeUri(url) {
  return String(url).replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
}

/**
 * OCR words as invisible text (render mode 3), each stretched to the width of the word in the
 * picture so selecting and searching line up with what is shown. Words under whiteout,
 * redaction or edited text are left out.
 */
async function drawOcrText(page, p, r, ctx, fonts) {
  const { PDFLib } = ctx;
  const skip = p.objects.filter((o) => o.type === 'redact' || o.type === 'whiteout' || (o.type === 'text' && o.cover)).map((o) => (o.type === 'text' ? o.cover : o));
  const frame = { ...p, baseRot: r.rot, rot: 0 };
  const keys = new Map();
  const ops = [];
  for (const l of r.lines) {
    for (const w of l.words) {
      const c = displayToNative(frame, w.x + w.w / 2, l.base - l.size * 0.3);
      if (skip.some((b) => c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h)) continue;
      const f = await fonts.get('helv', false, false, w.str);
      const width = f.font.widthOfTextAtSize(f.text, l.size);
      if (!width) continue;
      if (!keys.has(f.font)) keys.set(f.font, page.node.newFontDictionary(f.font.name, f.font.ref));
      const start = displayToNative(frame, w.x, l.base);
      const pt = toPdf(p, start.x, start.y);
      ops.push(
        PDFLib.beginText(),
        PDFLib.setFontAndSize(keys.get(f.font), l.size),
        PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.Invisible),
        PDFLib.setCharacterSqueeze(Math.max(1, Math.min(1000, (100 * w.w) / width))),
        PDFLib.rotateAndSkewTextDegreesAndTranslate(r.rot, 0, 0, pt.x, pt.y),
        PDFLib.showText(f.font.encodeText(f.text)),
        PDFLib.endText(),
      );
    }
  }
  if (ops.length) page.pushOperators(PDFLib.pushGraphicsState(), ...ops, PDFLib.popGraphicsState());
}

async function drawWatermark(page, p, wm, ctx, fonts) {
  const { PDFLib } = ctx;
  const f = await fonts.get(wm.font || 'helv', wm.bold !== false, false, wm.text || '');
  const size = wm.size || 60;
  const tw = f.font.widthOfTextAtSize(f.text, size);
  const ds = displaySize(p);
  const R = pageRotation(p);
  const center = displayToNative(p, ds.w / 2, ds.h / 2);
  const c = toPdf(p, center.x, center.y);
  const theta = ((R + (wm.angle ?? 45)) * Math.PI) / 180;
  const a = -tw / 2;
  const b = -size * 0.35;
  page.drawText(f.text, {
    x: c.x + a * Math.cos(theta) - b * Math.sin(theta),
    y: c.y + a * Math.sin(theta) + b * Math.cos(theta),
    size, font: f.font, color: hexToRgb(wm.color || '#d32f2f', PDFLib), opacity: wm.opacity ?? 0.2,
    rotate: PDFLib.degrees(R + (wm.angle ?? 45)),
  });
}

async function drawHeaderFooter(page, p, hf, ctx, fonts, vars) {
  const { PDFLib } = ctx;
  const size = hf.size || 10;
  const margin = hf.margin ?? 28;
  const ds = displaySize(p);
  const R = pageRotation(p);
  const slots = [
    ['header', 'left'], ['header', 'center'], ['header', 'right'],
    ['footer', 'left'], ['footer', 'center'], ['footer', 'right'],
  ];
  for (const [where, align] of slots) {
    const raw = hf[where]?.[align];
    if (!raw) continue;
    const f = await fonts.get(hf.font || 'helv', false, false, fillTokens(raw, vars));
    const tw = f.font.widthOfTextAtSize(f.text, size);
    const dx = align === 'left' ? margin : align === 'center' ? (ds.w - tw) / 2 : ds.w - margin - tw;
    const dy = where === 'header' ? margin + size * 0.75 : ds.h - margin;
    const n = displayToNative(p, dx, dy);
    const pt = toPdf(p, n.x, n.y);
    page.drawText(f.text, { x: pt.x, y: pt.y, size, font: f.font, color: hexToRgb(hf.color || '#333333', PDFLib), rotate: PDFLib.degrees(R) });
  }
}

/** Replaces references to removed pages everywhere except the page tree itself. */
function rewriteRefs(out, PDFLib, map) {
  if (!map.size) return;
  const { PDFRef, PDFDict, PDFArray, PDFStream, PDFName } = PDFLib;
  const ctx = out.context;
  const seen = new Set();
  const skipKeys = new Set(['Parent', 'Kids']);
  const visit = (obj) => {
    if (obj instanceof PDFRef) {
      if (seen.has(obj) || map.has(obj)) return;
      seen.add(obj);
      visit(ctx.lookup(obj));
    } else if (obj instanceof PDFDict) {
      for (const [k, val] of obj.entries()) {
        if (val instanceof PDFRef && map.has(val) && !skipKeys.has(k.asString().slice(1))) obj.set(k, map.get(val));
        else visit(val);
      }
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        const val = obj.get(i);
        if (val instanceof PDFRef && map.has(val)) obj.set(i, map.get(val));
        else visit(val);
      }
    } else if (obj instanceof PDFStream) {
      visit(obj.dict);
    }
  };
  visit(ctx.trailerInfo.Root);
  // Annotations of the remaining pages (links to removed pages).
  for (const pg of out.getPages()) visit(pg.node);
  void PDFName;
}

/** Removes form fields whose widgets are all on pages that are no longer in the document. */
function pruneFormFields(out, PDFLib, finalRefs) {
  const { PDFName, PDFArray, PDFRef } = PDFLib;
  const acro = out.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFLib.PDFDict);
  if (!acro) return;
  const live = new Set();
  for (const pg of out.getPages()) {
    const annots = pg.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.get(i);
      if (a instanceof PDFRef) live.add(a);
    }
  }
  const ctx = out.context;
  // A field node is kept if it is a live widget or has a kept descendant.
  const keep = (ref, depth = 0) => {
    if (depth > 32) return true;
    const node = ctx.lookup(ref);
    if (!(node instanceof PDFLib.PDFDict)) return false;
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (!kids) return live.has(ref);
    const kept = [];
    for (let i = 0; i < kids.size(); i++) {
      const k = kids.get(i);
      if (k instanceof PDFRef && keep(k, depth + 1)) kept.push(k);
    }
    if (kept.length !== kids.size()) node.set(PDFName.of('Kids'), ctx.obj(kept));
    return kept.length > 0 || live.has(ref);
  };
  const fields = acro.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fields) return;
  const kept = [];
  for (let i = 0; i < fields.size(); i++) {
    const f = fields.get(i);
    if (f instanceof PDFRef && keep(f)) kept.push(f);
  }
  acro.set(PDFName.of('Fields'), ctx.obj(kept));
  void finalRefs;
}

/** Writes a new outline (bookmarks): items = [{ title, pageId, children? }]. */
function writeOutline(out, PDFLib, items, pageRefs) {
  const { PDFName, PDFHexString, PDFNumber } = PDFLib;
  const ctx = out.context;
  if (!items.length) {
    out.catalog.delete(PDFName.of('Outlines'));
    return;
  }
  const rootRef = ctx.nextRef();
  const build = (list, parentRef) => {
    const refs = list.map(() => ctx.nextRef());
    let count = 0;
    list.forEach((it, i) => {
      const target = pageRefs.get(it.pageId);
      const dict = ctx.obj({
        Title: PDFHexString.fromText(it.title || 'Untitled'),
        Parent: parentRef,
        ...(target ? { Dest: [target, 'Fit'] } : {}),
      });
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < list.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      if (it.children?.length) {
        const c = build(it.children, refs[i]);
        dict.set(PDFName.of('First'), c.first);
        dict.set(PDFName.of('Last'), c.last);
        dict.set(PDFName.of('Count'), PDFNumber.of(-c.count)); // closed by default
      }
      ctx.assign(refs[i], dict);
      count++;
    });
    return { first: refs[0], last: refs[refs.length - 1], count };
  };
  const top = build(items, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: top.first, Last: top.last, Count: PDFNumber.of(top.count) }));
  out.catalog.set(PDFName.of('Outlines'), rootRef);
}

/** Deletes every object that can no longer be reached from the document's root. */
export function collectGarbage(out, PDFLib) {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = PDFLib;
  const ctx = out.context;
  const seen = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.Encrypt].filter(Boolean);
  // Fonts and pictures embedded in this session are written out by save() later; their
  // objects don't exist yet, so they can't be removed here.
  while (stack.length) {
    const obj = stack.pop();
    if (obj instanceof PDFRef) {
      if (seen.has(obj)) continue;
      seen.add(obj);
      const o = ctx.lookup(obj);
      if (o) stack.push(o);
    } else if (obj instanceof PDFDict) {
      for (const [, val] of obj.entries()) stack.push(val);
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) stack.push(obj.get(i));
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref)) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}
