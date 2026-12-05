// pdf.js wrapper: opens PDFs, renders pages, reads text, and paints pdfBot's own objects
// onto canvases (thumbnails, printing, redaction).
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { pageRotation, displaySize } from './model.js';
import { inkPath, arrowHead, LINE_HEIGHT } from './exporter.js';

const BASE = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}pdf.worker.min.mjs`;

export { pdfjs };
export const AnnotationMode = pdfjs.AnnotationMode;

/** CSS font stacks the editor uses for the standard PDF fonts (metrics match the exporter). */
export const STD_FONTS = {
  helv: { name: 'Sans (Helvetica)', css: 'Arial, Helvetica, "Liberation Sans", "DejaVu Sans", sans-serif' },
  times: { name: 'Serif (Times)', css: '"Times New Roman", Times, "Liberation Serif", "DejaVu Serif", serif' },
  courier: { name: 'Mono (Courier)', css: '"Courier New", Courier, "Liberation Mono", "DejaVu Sans Mono", monospace' },
};

let systemFonts = [];
export function setSystemFonts(list) {
  systemFonts = list;
}
export function fontCss(key) {
  if (STD_FONTS[key]) return STD_FONTS[key].css;
  const f = systemFonts.find((x) => x.id === key);
  return f ? `"${f.css}", ${STD_FONTS.helv.css}` : STD_FONTS.helv.css;
}

/**
 * Opens a PDF with pdf.js. If it needs a password, `askPassword(wrong)` is called until it
 * returns the right one (or null to give up).
 */
export async function loadPdf(bytes, { password = '', askPassword = null } = {}) {
  let pw = password;
  for (;;) {
    const task = pdfjs.getDocument({
      data: bytes.slice(), // pdf.js takes ownership of the buffer it gets
      password: pw,
      isEvalSupported: false,
      enableXfa: false,
      cMapUrl: `${BASE}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${BASE}standard_fonts/`,
      wasmUrl: `${BASE}wasm/`,
      iccUrl: `${BASE}iccs/`,
      verbosity: 0,
    });
    try {
      const pdf = await task.promise;
      return { pdf, task, password: pw };
    } catch (e) {
      if (e?.name === 'PasswordException' && askPassword) {
        task.destroy();
        const next = await askPassword(e.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
        if (next == null) throw Object.assign(new Error('cancelled'), { cancelled: true });
        pw = next;
        continue;
      }
      task.destroy();
      throw e;
    }
  }
}

/** Page sizes and rotation of every page: [{ w, h, view, baseRot }]. */
export async function pageInfos(pdf) {
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const vp = pg.getViewport({ scale: 1, rotation: 0 });
    out.push({ w: vp.width, h: vp.height, view: pg.view.slice(), baseRot: pg.rotate });
  }
  return out;
}

// ---------- render queue (a few pages at a time keeps the window responsive) ----------
const MAX_PARALLEL = 3;
let running = 0;
const queue = [];
function schedule(fn, priority = 0) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject, priority });
    queue.sort((a, b) => b.priority - a.priority);
    pump();
  });
}
function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const job = queue.shift();
    running++;
    Promise.resolve()
      .then(job.fn)
      .then(job.resolve, job.reject)
      .finally(() => {
        running--;
        pump();
      });
  }
}

/**
 * Renders one page (unrotated) into `canvas` at `scale` CSS px per point.
 * Returns a cancel function via opts.onTask.
 */
export function renderPage(src, index, canvas, scale, { annotationMode = AnnotationMode.ENABLE, priority = 0, isCancelled = () => false, dpr = window.devicePixelRatio || 1 } = {}) {
  return schedule(async () => {
    if (isCancelled()) return false;
    const page = await src.pdf.getPage(index + 1);
    const vp = page.getViewport({ scale: scale * dpr, rotation: 0 });
    const w = Math.max(1, Math.floor(vp.width));
    const h = Math.max(1, Math.floor(vp.height));
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    const task = page.render({ canvasContext: ctx, viewport: vp, annotationMode });
    try {
      await task.promise;
    } catch (e) {
      if (e?.name === 'RenderingCancelledException') return false;
      throw e;
    }
    if (isCancelled()) return false;
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(tmp, 0, 0);
    tmp.width = 0;
    return true;
  }, priority);
}

// ---------- text ----------
const textCache = new WeakMap(); // src → Map(index → lines)

/**
 * Text lines of a page in page space (top-left origin): [{ x, y, w, h, str, size, font, bold, italic, items }].
 * Neighbouring pieces on the same line are joined so whole phrases can be edited at once.
 */
export async function pageText(src, index) {
  let m = textCache.get(src);
  if (!m) textCache.set(src, (m = new Map()));
  if (m.has(index)) return m.get(index);
  const p = (async () => {
    const page = await src.pdf.getPage(index + 1);
    const vp = page.getViewport({ scale: 1, rotation: 0 });
    const tc = await page.getTextContent();
    // Make sure font objects are available to read their names (bold/italic, family).
    await page.getOperatorList().catch(() => null);
    const pieces = [];
    for (const it of tc.items) {
      if (!it.str || !it.transform) continue;
      const tx = pdfjs.Util.transform(vp.transform, it.transform);
      const angle = Math.atan2(tx[1], tx[0]);
      if (Math.abs(angle) > 0.02) continue; // only horizontal text can be edited in place
      const fh = Math.hypot(tx[2], tx[3]);
      if (!fh) continue;
      const st = tc.styles[it.fontName] || {};
      const asc = st.ascent || 0.8;
      const desc = Math.abs(st.descent || -0.2);
      let fname = '';
      try {
        if (page.commonObjs.has(it.fontName)) fname = page.commonObjs.get(it.fontName)?.name || '';
      } catch {
        /* not loaded */
      }
      pieces.push({
        x: tx[4], y: tx[5] - fh * asc, w: it.width * vp.scale, h: fh * (asc + desc), base: tx[5], size: fh, str: it.str,
        family: st.fontFamily || '', fname,
        bold: /bold|black|heavy|semibold|demi/i.test(fname), italic: /italic|oblique/i.test(fname),
      });
    }
    // Join pieces into lines.
    pieces.sort((a, b) => a.base - b.base || a.x - b.x);
    const lines = [];
    for (const pc of pieces) {
      const last = lines[lines.length - 1];
      const gap = last ? pc.x - (last.x + last.w) : 0;
      if (last && Math.abs(pc.base - last.base) < last.size * 0.35 && Math.abs(pc.size - last.size) < last.size * 0.25 && gap > -last.size * 0.5 && gap < last.size * 1.2) {
        const space = gap > last.size * 0.15 && !/\s$/.test(last.str) && !/^\s/.test(pc.str) ? ' ' : '';
        last.str += space + pc.str;
        const right = Math.max(last.x + last.w, pc.x + pc.w);
        last.y = Math.min(last.y, pc.y);
        last.h = Math.max(last.h, pc.y + pc.h - last.y);
        last.w = right - last.x;
        last.items.push(pc);
      } else {
        lines.push({ ...pc, items: [pc] });
      }
    }
    for (const l of lines) l.str = l.str.replace(/\s+$/, '');
    return lines.filter((l) => l.str.trim());
  })();
  m.set(index, p);
  return p;
}

/** Plain text of a page (for search and "Export text"). */
export async function pagePlainText(src, index) {
  const lines = await pageText(src, index);
  let out = '';
  let lastBase = null;
  for (const l of lines) {
    if (lastBase !== null) out += Math.abs(l.base - lastBase) > l.size * 0.5 ? '\n' : ' ';
    out += l.str;
    lastBase = l.base;
  }
  return out;
}

/** Links on a page (web links and links to other pages) in page space. */
export async function pageLinks(src, index) {
  const page = await src.pdf.getPage(index + 1);
  const vp = page.getViewport({ scale: 1, rotation: 0 });
  const annots = await page.getAnnotations({ intent: 'display' });
  const out = [];
  for (const a of annots) {
    if (a.subtype !== 'Link') continue;
    const [x1, y1, x2, y2] = viewportRect(vp, a.rect);
    const rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    if (a.url || a.unsafeUrl) out.push({ ...rect, url: a.url || a.unsafeUrl });
    else if (a.dest) out.push({ ...rect, dest: a.dest });
  }
  return out;
}

/** Form fields on a page: [{ name, type: 'text'|'checkbox'|'radio'|'select', rect, value, options, multiline, exportValue, readOnly }]. */
export async function pageFields(src, index) {
  const page = await src.pdf.getPage(index + 1);
  const vp = page.getViewport({ scale: 1, rotation: 0 });
  const annots = await page.getAnnotations({ intent: 'display' });
  const out = [];
  for (const a of annots) {
    if (a.subtype !== 'Widget' || !a.fieldName || a.hidden) continue;
    const [x1, y1, x2, y2] = viewportRect(vp, a.rect);
    const rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    const base = { name: a.fieldName, rect, readOnly: !!a.readOnly, size: a.textSize || 0 };
    if (a.fieldType === 'Tx') out.push({ ...base, type: 'text', value: a.fieldValue ?? '', multiline: !!a.multiLine, maxLen: a.maxLen || 0, comb: !!a.comb });
    else if (a.fieldType === 'Btn' && a.checkBox) out.push({ ...base, type: 'checkbox', value: a.fieldValue && a.fieldValue !== 'Off', exportValue: a.exportValue || 'Yes' });
    else if (a.fieldType === 'Btn' && a.radioButton) out.push({ ...base, type: 'radio', value: a.fieldValue, exportValue: a.buttonValue });
    else if (a.fieldType === 'Ch') out.push({ ...base, type: 'select', value: Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue, options: (a.options || []).map((o) => ({ value: o.exportValue, label: o.displayValue })) });
  }
  return out;
}

/** PDF rectangle → viewport rectangle (pdf.js 6 dropped convertToViewportRectangle). */
function viewportRect(vp, r) {
  const [x1, y1] = vp.convertToViewportPoint(r[0], r[1]);
  const [x2, y2] = vp.convertToViewportPoint(r[2], r[3]);
  return [x1, y1, x2, y2];
}

/** The document outline as [{ title, index (0-based page), children }]. */
export async function outline(pdf) {
  const items = (await pdf.getOutline().catch(() => null)) || [];
  const resolve = async (list, depth = 0) => {
    const out = [];
    for (const it of list.slice(0, 2000)) {
      let index = null;
      try {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) index = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0];
      } catch {
        /* broken destination */
      }
      out.push({ title: it.title || 'Untitled', index, children: depth < 8 && it.items?.length ? await resolve(it.items, depth + 1) : [] });
    }
    return out;
  };
  return resolve(items);
}

export async function destIndex(pdf, dest) {
  try {
    let d = dest;
    if (typeof d === 'string') d = await pdf.getDestination(d);
    if (Array.isArray(d) && d[0]) return typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0];
  } catch {
    /* ignore */
  }
  return null;
}

// ---------- painting pdfBot's objects onto a canvas ----------
const imgCache = new Map(); // asset id → HTMLImageElement
function assetImage(asset, id) {
  if (imgCache.has(id)) return imgCache.get(id);
  const img = new Image();
  img.src = asset.url;
  imgCache.set(id, img);
  return img;
}
export async function preloadAssets(doc) {
  await Promise.all([...doc.assets.entries()].map(([id, a]) => {
    const img = assetImage(a, id);
    return img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; });
  }));
}

/** Paints objects in page space onto ctx (already scaled so 1 unit = 1 point). */
export function paintObjects(ctx, page, doc, { redactOnly = false } = {}) {
  for (const o of page.objects) {
    if (redactOnly && o.type !== 'redact') continue;
    ctx.save();
    ctx.globalAlpha = o.opacity ?? 1;
    switch (o.type) {
      case 'redact':
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#000';
        ctx.fillRect(o.x, o.y, o.w, o.h);
        break;
      case 'whiteout':
        ctx.fillStyle = o.fill || '#fff';
        ctx.fillRect(o.x, o.y, o.w, o.h);
        break;
      case 'rect':
      case 'ellipse':
        ctx.beginPath();
        if (o.type === 'rect') ctx.rect(o.x, o.y, o.w, o.h);
        else ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.abs(o.w / 2), Math.abs(o.h / 2), 0, 0, Math.PI * 2);
        if (o.fill) {
          ctx.fillStyle = o.fill;
          ctx.fill();
        }
        if (o.stroke && (o.width ?? 2) > 0) {
          ctx.strokeStyle = o.stroke;
          ctx.lineWidth = o.width ?? 2;
          ctx.stroke();
        }
        break;
      case 'line':
      case 'arrow': {
        ctx.strokeStyle = o.stroke;
        ctx.fillStyle = o.stroke;
        ctx.lineWidth = o.width ?? 2;
        ctx.lineCap = 'round';
        let end = [o.x2, o.y2];
        if (o.type === 'arrow') {
          const h = arrowHead(o);
          end = h.lineEnd;
          ctx.beginPath();
          ctx.moveTo(...h.tip);
          ctx.lineTo(...h.p1);
          ctx.lineTo(...h.p2);
          ctx.closePath();
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(o.x1, o.y1);
        ctx.lineTo(...end);
        ctx.stroke();
        break;
      }
      case 'ink':
        ctx.strokeStyle = o.stroke;
        ctx.lineWidth = o.width ?? 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const s of o.paths) ctx.stroke(new Path2D(inkPath(s)));
        break;
      case 'highlight':
        ctx.globalAlpha = o.opacity ?? 0.4;
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = o.color;
        for (const r of o.rects) ctx.fillRect(r.x, r.y, r.w, r.h);
        break;
      case 'underline':
      case 'strike':
        ctx.fillStyle = o.color;
        for (const r of o.rects) {
          const t = Math.max(0.8, r.h * 0.07);
          ctx.fillRect(r.x, o.type === 'underline' ? r.y + r.h - t : r.y + r.h * 0.55 - t / 2, r.w, t);
        }
        break;
      case 'text':
      case 'image':
      case 'stamp': {
        if (o.type === 'text' && o.cover) {
          ctx.fillStyle = o.cover.color || '#fff';
          ctx.fillRect(o.cover.x, o.cover.y, o.cover.w, o.cover.h);
        }
        const R = o.orient || 0;
        const swap = R === 90 || R === 270;
        const cw = swap ? o.h : o.w;
        const ch = swap ? o.w : o.h;
        ctx.translate(o.x + o.w / 2, o.y + o.h / 2);
        ctx.rotate((-R * Math.PI) / 180);
        ctx.translate(-cw / 2, -ch / 2);
        if (o.type === 'text') {
          if (o.bg) {
            ctx.fillStyle = o.bg;
            ctx.fillRect(0, 0, cw, ch);
          }
          const size = o.size || 12;
          ctx.font = `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${size}px ${fontCss(o.font)}`;
          ctx.fillStyle = o.color || '#000';
          ctx.textBaseline = 'middle';
          const lh = size * (o.lh || LINE_HEIGHT);
          String(o.text || '').split('\n').forEach((line, i) => {
            const w = ctx.measureText(line).width;
            const x = o.align === 'center' ? (cw - w) / 2 : o.align === 'right' ? cw - w : 0;
            ctx.fillText(line, x, i * lh + lh / 2);
          });
        } else if (o.type === 'image') {
          const a = doc.assets.get(o.asset);
          if (a) {
            const img = assetImage(a, o.asset);
            if (img.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, cw, ch);
          }
        } else {
          const bw = Math.max(1.5, Math.min(ch * 0.06, 3));
          ctx.strokeStyle = o.color;
          ctx.lineWidth = bw;
          ctx.strokeRect(bw / 2, bw / 2, cw - bw, ch - bw);
          ctx.fillStyle = o.color;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `bold ${(o.sub ? 0.42 : 0.52) * ch}px ${STD_FONTS.helv.css}`;
          const tw = ctx.measureText(o.text).width;
          if (tw > cw - bw * 6) ctx.font = `bold ${((o.sub ? 0.42 : 0.52) * ch * (cw - bw * 6)) / tw}px ${STD_FONTS.helv.css}`;
          ctx.fillText(o.text, cw / 2, o.sub ? ch * 0.38 : ch / 2);
          if (o.sub) {
            ctx.font = `${ch * 0.2}px ${STD_FONTS.helv.css}`;
            ctx.fillText(o.sub, cw / 2, ch * 0.76, cw - bw * 6);
          }
        }
        break;
      }
      case 'note':
        ctx.fillStyle = o.color || '#f5c400';
        ctx.strokeStyle = 'rgba(0,0,0,.35)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.roundRect?.(o.x, o.y, 22, 22, 3);
        ctx.fill();
        ctx.stroke();
        break;
      default:
        break;
    }
    ctx.restore();
  }
}

/**
 * Draws a page as shown (rotated, with pdfBot's objects) into a new canvas of `scale` px/pt.
 * Used for thumbnails, printing and "export as picture".
 */
export async function renderComposite(doc, page, scale, { priority = 0, objects = true, isCancelled, dpr = 1 } = {}) {
  const native = document.createElement('canvas');
  const src = page.src ? doc.sources.get(page.src) : null;
  if (src) {
    const ok = await renderPage(src, page.index, native, scale, { priority, isCancelled, dpr });
    if (!ok) return null;
  } else {
    native.width = Math.max(1, Math.floor(page.w * scale * dpr));
    native.height = Math.max(1, Math.floor(page.h * scale * dpr));
    const c = native.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, native.width, native.height);
  }
  const k = native.width / page.w;
  const nctx = native.getContext('2d');
  if (objects) {
    nctx.save();
    nctx.scale(k, k);
    paintObjects(nctx, page, doc);
    nctx.restore();
  }
  const r = pageRotation(page);
  const out = document.createElement('canvas');
  const swap = r === 90 || r === 270;
  out.width = swap ? native.height : native.width;
  out.height = swap ? native.width : native.height;
  const octx = out.getContext('2d');
  octx.save();
  if (r === 90) octx.translate(out.width, 0);
  if (r === 180) octx.translate(out.width, out.height);
  if (r === 270) octx.translate(0, out.height);
  octx.rotate((r * Math.PI) / 180);
  octx.drawImage(native, 0, 0);
  octx.restore();
  if (objects && doc.watermark) {
    octx.save();
    octx.scale(k, k);
    const ds = displaySize(page);
    const wm = doc.watermark;
    octx.globalAlpha = wm.opacity ?? 0.2;
    octx.fillStyle = wm.color || '#d32f2f';
    octx.font = `${wm.bold !== false ? 'bold ' : ''}${wm.size || 60}px ${fontCss(wm.font || 'helv')}`;
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    octx.translate(ds.w / 2, ds.h / 2);
    octx.rotate((-(wm.angle ?? 45) * Math.PI) / 180);
    octx.fillText(wm.text || '', 0, 0);
    octx.restore();
  }
  native.width = 0;
  return out;
}

export function canvasToBytes(canvas, type = 'image/jpeg', quality = 0.9) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (b) => {
      if (!b) return reject(new Error('could not encode picture'));
      resolve(new Uint8Array(await b.arrayBuffer()));
    }, type, quality);
  });
}

/** The original page with redaction boxes burned in, as a JPEG (page space, unrotated). */
export async function rasterizeForRedaction(doc, page, dpi = 200) {
  const scale = dpi / 72;
  const c = document.createElement('canvas');
  const src = page.src ? doc.sources.get(page.src) : null;
  if (src) await renderPage(src, page.index, c, scale, { priority: 10, dpr: 1 });
  else {
    c.width = Math.ceil(page.w * scale);
    c.height = Math.ceil(page.h * scale);
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
  }
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(c.width / page.w, c.height / page.h);
  paintObjects(ctx, page, doc, { redactOnly: true });
  ctx.restore();
  const bytes = await canvasToBytes(c, 'image/jpeg', 0.9);
  c.width = 0;
  return { bytes, w: page.w, h: page.h };
}

