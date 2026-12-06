// The editable document: an ordered list of pages (each pointing at a page of one of the
// source PDFs, or blank) plus everything the user added on top. Sources are never changed;
// the finished PDF is built from this model when saving (see exporter.js).
//
// Coordinates of objects are in PDF points in the page's own (unrotated) space, with the
// origin at the top-left of the visible page area (pdf.js "view"/crop box) and y pointing down.

export const PAGE_SIZES = {
  a4: { name: 'A4', w: 595.28, h: 841.89 },
  letter: { name: 'Letter', w: 612, h: 792 },
  legal: { name: 'Legal', w: 612, h: 1008 },
  a3: { name: 'A3', w: 841.89, h: 1190.55 },
  a5: { name: 'A5', w: 419.53, h: 595.28 },
};

let seq = 0;
export const uid = (p = 'o') => `${p}${Date.now().toString(36)}${(++seq).toString(36)}`;

export const clone = (x) => (typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x)));

/** Key under which a page's OCR result is stored: the underlying page, not its position. */
export const ocrKey = (p) => (p.src ? `${p.src}:${p.index}` : p.id);

/** Total rotation shown on screen for a page (0/90/180/270). */
export const pageRotation = (p) => (((p.baseRot || 0) + (p.rot || 0)) % 360 + 360) % 360;

/** Size of the page as shown (after rotation). */
export function displaySize(p) {
  const r = pageRotation(p);
  return r === 90 || r === 270 ? { w: p.h, h: p.w } : { w: p.w, h: p.h };
}

/**
 * Maps a point on the page as shown (top-left origin, after rotation) to the page's own space.
 * Inverse of the CSS transform used by the editor (see editor.js, pageTransform()).
 */
export function displayToNative(p, dx, dy) {
  const r = pageRotation(p);
  if (r === 90) return { x: dy, y: p.h - dx };
  if (r === 180) return { x: p.w - dx, y: p.h - dy };
  if (r === 270) return { x: p.w - dy, y: dx };
  return { x: dx, y: dy };
}

export function nativeToDisplay(p, x, y) {
  const r = pageRotation(p);
  if (r === 90) return { x: p.h - y, y: x };
  if (r === 180) return { x: p.w - x, y: p.h - y };
  if (r === 270) return { x: y, y: p.w - x };
  return { x, y };
}

/**
 * Parses page ranges like "1-3, 5, 8-" (1-based, inclusive) into 0-based indices.
 * Returns null when the text is not a valid range list.
 */
export function parseRanges(text, count) {
  const s = String(text || '').trim();
  if (!s) return null;
  const out = [];
  for (const part of s.split(/[,;]+/)) {
    const t = part.trim().toLowerCase();
    if (!t) continue;
    let m;
    if (t === 'all' || t === '*') {
      for (let i = 0; i < count; i++) out.push(i);
    } else if (t === 'odd' || t === 'even') {
      for (let i = t === 'odd' ? 0 : 1; i < count; i += 2) out.push(i);
    } else if ((m = /^(\d+)$/.exec(t))) {
      const n = +m[1];
      if (n < 1 || n > count) return null;
      out.push(n - 1);
    } else if ((m = /^(\d*)\s*-\s*(\d*)$/.exec(t))) {
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? +m[2] : count;
      if (a < 1 || b > count || a > b) return null;
      for (let i = a; i <= b; i++) out.push(i - 1);
    } else return null;
  }
  return out.length ? out : null;
}

/**
 * Where a link goes, from what the user typed: a page number, an e-mail address or a web
 * address (https:// is added when missing). Returns { page } or { url }, or null if unusable.
 */
export function parseLinkTarget(text, pageCount) {
  const s = String(text || '').trim();
  if (/^\d+$/.test(s)) {
    const n = +s;
    return n >= 1 && n <= pageCount ? { page: n } : null;
  }
  if (/^[^\s@/:]+@[^\s@/]+\.[a-z]{2,}$/i.test(s)) return { url: `mailto:${s}` };
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol === 'mailto:') return /@/.test(u.pathname) ? { url: u.href } : null;
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) return null;
    return { url: u.href };
  } catch {
    return null;
  }
}

/** Turns sorted 0-based indices back into a compact "1-3, 5" text. */
export function formatRanges(indices) {
  const s = [...new Set(indices)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(i === j ? `${s[i] + 1}` : `${s[i] + 1}-${s[j] + 1}`);
    i = j;
  }
  return parts.join(', ');
}

/** Splits page count into groups for "split every N pages". */
export function chunk(count, every) {
  const out = [];
  for (let i = 0; i < count; i += every) out.push(Array.from({ length: Math.min(every, count - i) }, (_, k) => i + k));
  return out;
}

/** Bounding box of any object, in page space. */
export function objectBox(o) {
  if (o.type === 'line' || o.type === 'arrow') {
    const pad = (o.width || 2) / 2 + 4;
    return { x: Math.min(o.x1, o.x2) - pad, y: Math.min(o.y1, o.y2) - pad, w: Math.abs(o.x2 - o.x1) + pad * 2, h: Math.abs(o.y2 - o.y1) + pad * 2 };
  }
  if (o.type === 'ink') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of o.paths) for (const [x, y] of s) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    const pad = (o.width || 2) / 2 + 2;
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
  }
  if (o.type === 'highlight' || o.type === 'underline' || o.type === 'strike') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of o.rects) {
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  if (o.type === 'note') return { x: o.x, y: o.y, w: 22, h: 22 };
  return { x: o.x, y: o.y, w: o.w, h: o.h };
}

/** Moves any object by (dx, dy). */
export function moveObject(o, dx, dy) {
  if (o.type === 'line' || o.type === 'arrow') {
    o.x1 += dx; o.x2 += dx; o.y1 += dy; o.y2 += dy;
  } else if (o.type === 'ink') {
    o.paths = o.paths.map((s) => s.map(([x, y]) => [x + dx, y + dy]));
  } else if (o.type === 'highlight' || o.type === 'underline' || o.type === 'strike') {
    o.rects = o.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }));
  } else {
    o.x += dx; o.y += dy;
  }
}

/** Scales an object from box `from` to box `to` (used by resize handles). */
export function resizeObject(o, from, to) {
  const sx = from.w ? to.w / from.w : 1;
  const sy = from.h ? to.h / from.h : 1;
  const mx = (x) => to.x + (x - from.x) * sx;
  const my = (y) => to.y + (y - from.y) * sy;
  if (o.type === 'line' || o.type === 'arrow') {
    o.x1 = mx(o.x1); o.x2 = mx(o.x2); o.y1 = my(o.y1); o.y2 = my(o.y2);
  } else if (o.type === 'ink') {
    o.paths = o.paths.map((s) => s.map(([x, y]) => [mx(x), my(y)]));
  } else if (o.type === 'highlight' || o.type === 'underline' || o.type === 'strike') {
    o.rects = o.rects.map((r) => ({ x: mx(r.x), y: my(r.y), w: r.w * sx, h: r.h * sy }));
  } else {
    o.x = to.x; o.y = to.y; o.w = to.w; o.h = to.h;
  }
}

/** The editable state that undo/redo covers (sources and assets never change). */
const STATE_KEYS = ['pages', 'forms', 'meta', 'security', 'watermark', 'headerFooter', 'flattenForms', 'bookmarks'];

export class DocModel {
  constructor({ name = 'Untitled.pdf', fileId = null, readOnly = false } = {}) {
    this.key = uid('d');
    this.name = name;
    this.fileId = fileId; // recent-list id of the file on disk, null for new documents
    this.readOnly = readOnly;
    this.sources = new Map(); // srcId → { bytes, password, pdf (pdf.js), name }
    this.baseSrc = null; // the source the document was opened from (keeps its forms, links, outline)
    this.assets = new Map(); // assetId → { bytes, type: 'png'|'jpg', w, h, url }
    this.pages = [];
    this.forms = {}; // form field name → value the user entered
    this.formFields = new Map(); // srcId → fields found in that source (from pdf.js)
    this.meta = { title: '', author: '', subject: '', keywords: '' };
    this.security = null; // { userPassword, ownerPassword, permissions }
    this.watermark = null;
    this.headerFooter = null;
    this.flattenForms = false;
    this.bookmarks = null; // null = keep the original outline
    // Recognized text of scanned pages (see ocr.js). Not part of undo: it describes the
    // pages' pictures, it doesn't change them.
    this.ocr = new Map();
    this.undoStack = [];
    this.redoStack = [];
    this.stateId = 0;
    this.savedStateId = 0;
    this.nextState = 1;
    this.listeners = new Set();
  }

  get dirty() {
    return this.stateId !== this.savedStateId;
  }

  markSaved() {
    this.savedStateId = this.stateId;
    this.emit({ saved: true });
  }

  /** New documents (merge results etc.) start out unsaved. */
  markUnsaved() {
    this.savedStateId = -1;
    this.emit({});
  }

  /** Stores OCR results (Map key → result). The document then has something to save. */
  addOcr(results) {
    for (const [k, r] of results) this.ocr.set(k, r);
    this.ocrRev = (this.ocrRev || 0) + 1;
    this.savedStateId = -1;
    this.emit({ ocr: true });
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(e) {
    for (const fn of this.listeners) fn(e);
  }

  addSource(bytes, { password = '', name = '' } = {}) {
    const id = uid('s');
    this.sources.set(id, { bytes, password, name, pdf: null });
    if (!this.baseSrc) this.baseSrc = id;
    return id;
  }

  addAsset(asset) {
    const id = uid('a');
    this.assets.set(id, asset);
    return id;
  }

  /** Page record for page `index` of a source. info: { w, h, view, baseRot }. */
  static sourcePage(srcId, index, info) {
    return { id: uid('p'), src: srcId, index, w: info.w, h: info.h, view: info.view, baseRot: info.baseRot || 0, rot: 0, objects: [], crop: null };
  }

  static blankPage(w, h) {
    return { id: uid('p'), src: null, index: 0, w, h, view: [0, 0, w, h], baseRot: 0, rot: 0, objects: [], crop: null };
  }

  snapshot() {
    const s = {};
    for (const k of STATE_KEYS) s[k] = clone(this[k]);
    return s;
  }

  restore(s) {
    for (const k of STATE_KEYS) this[k] = clone(s[k]);
  }

  /**
   * Runs `fn` as one undoable change. `fn` mutates the model directly.
   * `merge` lets fast repeated edits (typing, nudging) collapse into one undo step.
   */
  change(label, fn, { merge = null } = {}) {
    const before = { state: this.snapshot(), stateId: this.stateId, label, merge };
    const r = fn();
    const top = this.undoStack[this.undoStack.length - 1];
    if (!(merge && top && top.merge === merge && this.redoStack.length === 0)) {
      this.undoStack.push(before);
      if (this.undoStack.length > 200) this.undoStack.shift();
    }
    this.redoStack = [];
    this.stateId = this.nextState++;
    this.emit({ label });
    return r;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.redoStack.push({ state: this.snapshot(), stateId: this.stateId, label: e.label });
    this.restore(e.state);
    this.stateId = e.stateId;
    this.emit({ undo: e.label });
    return e.label;
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.undoStack.push({ state: this.snapshot(), stateId: this.stateId, label: e.label });
    this.restore(e.state);
    this.stateId = e.stateId;
    this.emit({ redo: e.label });
    return e.label;
  }

  /** Breaks the typing-merge chain so the next edit is its own undo step. */
  seal() {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.merge = null;
  }

  pageIndex(pageId) {
    return this.pages.findIndex((p) => p.id === pageId);
  }

  page(pageId) {
    return this.pages.find((p) => p.id === pageId) || null;
  }

  findObject(objId) {
    for (const p of this.pages) {
      const o = p.objects.find((x) => x.id === objId);
      if (o) return { page: p, obj: o };
    }
    return null;
  }

  // ---------- page operations (callers wrap them in change()) ----------
  rotatePages(ids, delta) {
    for (const p of this.pages) if (ids.includes(p.id)) p.rot = (((p.rot + delta) % 360) + 360) % 360;
  }

  deletePages(ids) {
    this.pages = this.pages.filter((p) => !ids.includes(p.id));
  }

  duplicatePages(ids) {
    const out = [];
    for (const p of this.pages) {
      out.push(p);
      if (ids.includes(p.id)) out.push({ ...clone(p), id: uid('p'), objects: p.objects.map((o) => ({ ...clone(o), id: uid() })) });
    }
    this.pages = out;
  }

  /** Moves pages `ids` (in their current order) so they start at position `to` in the remaining list. */
  movePages(ids, to) {
    const moving = this.pages.filter((p) => ids.includes(p.id));
    const before = this.pages.slice(0, to).filter((p) => !ids.includes(p.id)).length;
    const rest = this.pages.filter((p) => !ids.includes(p.id));
    rest.splice(before, 0, ...moving);
    this.pages = rest;
  }

  insertPages(pages, at) {
    this.pages.splice(Math.max(0, Math.min(at, this.pages.length)), 0, ...pages);
  }

  reversePages(ids) {
    const idx = this.pages.map((p, i) => (ids.includes(p.id) ? i : -1)).filter((i) => i >= 0);
    const sel = idx.map((i) => this.pages[i]).reverse();
    idx.forEach((i, k) => (this.pages[i] = sel[k]));
  }

  addObject(pageId, obj) {
    const p = this.page(pageId);
    if (!p) return null;
    const o = { id: uid(), ...obj };
    p.objects.push(o);
    return o;
  }

  removeObjects(ids) {
    for (const p of this.pages) p.objects = p.objects.filter((o) => !ids.includes(o.id));
  }
}
