// Text recognition (OCR) for scanned pages, with Tesseract running offline in a worker.
// Results are kept per page (doc.ocr) in the page's own space and are used by the editor
// (find, edit text, highlight), by "Save text" / "Save as Word", and by the exporter, which
// writes them into the PDF as invisible text so the saved file is searchable.
import { renderComposite } from './engine.js';
import { displaySize, displayToNative, pageRotation, ocrKey } from './model.js';

export { ocrKey };

export const OCR_LANGS = [
  { id: 'eng', label: 'English' },
  { id: 'deu', label: 'German' },
  { id: 'fra', label: 'French' },
  { id: 'spa', label: 'Spanish' },
  { id: 'ita', label: 'Italian' },
  { id: 'rus', label: 'Russian' },
  { id: 'ukr', label: 'Ukrainian' },
];

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
const DPI = 300;

export const pageOcr = (doc, p) => doc.ocr?.get(ocrKey(p)) || null;

let tesseract = null;
async function lib() {
  if (!tesseract) tesseract = (await import('../vendor/tesseract/tesseract.esm.min.js')).default;
  return tesseract;
}

/**
 * Recognizes the text of `pages`. Calls progress(done, total, note) and stops when
 * isCancelled() returns true. Returns Map(ocrKey → result) for the pages that were read.
 */
export async function recognize(doc, pages, langs, { progress = () => {}, isCancelled = () => false } = {}) {
  const T = await lib();
  let pageNo = 0;
  const worker = await T.createWorker(langs.join('+'), 1, {
    workerPath: `${BASE}worker.min.js`,
    corePath: `${BASE}core/`,
    langPath: `${BASE}lang`,
    workerBlobURL: false,
    cacheMethod: 'none',
    gzip: true,
    logger: (m) => {
      if (m.status === 'recognizing text') progress(pageNo + (m.progress || 0), pages.length);
    },
  });
  const out = new Map();
  try {
    for (const p of pages) {
      if (isCancelled()) break;
      progress(pageNo, pages.length);
      const canvas = await renderComposite(doc, p, DPI / 72, { priority: 5, dpr: 1, objects: 'scan' });
      if (!canvas) continue;
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
      const scale = canvas.width / displaySize(p).w;
      canvas.width = 0;
      out.set(ocrKey(p), toResult(p, data.blocks || [], scale));
      pageNo++;
    }
  } finally {
    await worker.terminate().catch(() => {});
  }
  return out;
}

/** Tesseract blocks (pixels of the page as shown) → lines and words in points. */
export function toResult(p, blocks, scale) {
  const lines = [];
  let par = 0;
  for (const b of blocks) {
    for (const pg of b.paragraphs || []) {
      par++;
      for (const ln of pg.lines || []) {
        const words = (ln.words || []).filter((w) => w.text.trim() && w.confidence > 20);
        if (!words.length) continue;
        const base = (ln.baseline?.y0 ?? ln.bbox.y1) / scale;
        const top = ln.bbox.y0 / scale;
        // Ascenders reach about 0.75 of the font size above the baseline.
        const size = Math.max(4, Math.min(200, (base - top) / 0.75));
        const ws = words.map((w) => ({ str: w.text.trim(), x: w.bbox.x0 / scale, w: (w.bbox.x1 - w.bbox.x0) / scale }));
        const x = ws[0].x;
        const right = ws[ws.length - 1].x + ws[ws.length - 1].w;
        lines.push({
          str: ws.map((w) => w.str).join(' '), x, y: base - size * 0.9, w: right - x, h: size * 1.15, base, size, par, words: ws,
          bold: false, italic: false, family: '', fname: '', ocr: true,
        });
      }
    }
  }
  const ds = displaySize(p);
  return { rot: pageRotation(p), w: ds.w, h: ds.h, lines };
}

/** A rectangle given in the OCR frame (page as shown when it was read) → page space. */
export function ocrRectToNative(p, r, rect) {
  const fake = { ...p, baseRot: r.rot, rot: 0 };
  const a = displayToNative(fake, rect.x, rect.y);
  const b = displayToNative(fake, rect.x + rect.w, rect.y + rect.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/**
 * OCR lines usable by the editor's text layer (edit text, highlight): only text that runs left
 * to right in the page's own space, i.e. pages read without rotation.
 */
export function editableOcrLines(doc, p) {
  const r = pageOcr(doc, p);
  if (!r || r.rot !== 0) return [];
  return r.lines.map((l) => ({ ...l, items: [l] }));
}

/** Find hits in OCR text, as page-space rectangles. */
export function ocrHits(doc, p, needle) {
  const r = pageOcr(doc, p);
  if (!r) return [];
  const hits = [];
  for (const l of r.lines) {
    const hay = l.str.toLocaleLowerCase();
    let i = hay.indexOf(needle);
    while (i >= 0) {
      const cw = l.w / Math.max(1, l.str.length);
      hits.push(ocrRectToNative(p, r, { x: l.x + cw * i, y: l.y, w: cw * needle.length, h: l.h }));
      i = hay.indexOf(needle, i + needle.length);
    }
  }
  return hits;
}

/** Plain text of the OCR result of a page. */
export function ocrPlainText(doc, p) {
  const r = pageOcr(doc, p);
  if (!r) return '';
  let out = '';
  let lastPar = null;
  for (const l of r.lines) {
    if (lastPar !== null) out += l.par !== lastPar ? '\n\n' : '\n';
    out += l.str;
    lastPar = l.par;
  }
  return out;
}
