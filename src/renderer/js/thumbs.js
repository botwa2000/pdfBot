// Page thumbnails (with the user's edits drawn in) as blob: URLs, cached by content.
import { pageRotation, displaySize } from './model.js';
import { renderComposite, canvasToBytes } from './engine.js';

const cache = new Map(); // key → Promise<url>
const MAX = 800;

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Changes whenever what the page looks like changes. */
export function pageSig(doc, p) {
  return hash(`${p.src}:${p.index}:${p.w}x${p.h}:${pageRotation(p)}:${p.crop ? JSON.stringify(p.crop) : ''}:${p.objects.length ? JSON.stringify(p.objects) : ''}:${doc.watermark ? JSON.stringify(doc.watermark) : ''}`);
}

/** URL of a thumbnail `width` CSS px wide. Resolves to null if rendering failed. */
export function thumbUrl(doc, p, width, { priority = 0 } = {}) {
  const key = `${doc.key}|${p.id}|${width}|${pageSig(doc, p)}`;
  if (cache.has(key)) {
    const v = cache.get(key);
    cache.delete(key);
    cache.set(key, v); // most recently used
    return v;
  }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const prom = (async () => {
    try {
      const ds = displaySize(p);
      const c = await renderComposite(doc, p, width / ds.w, { priority, dpr });
      if (!c) return null;
      const bytes = await canvasToBytes(c, 'image/jpeg', 0.85);
      c.width = 0;
      return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    } catch (e) {
      console.warn('thumbnail failed', e);
      return null;
    }
  })();
  cache.set(key, prom);
  while (cache.size > MAX) {
    const [k, v] = cache.entries().next().value;
    cache.delete(k);
    v.then((u) => u && URL.revokeObjectURL(u));
  }
  return prom;
}

/** Forgets every thumbnail of a closed document. */
export function dropDoc(doc) {
  for (const [k, v] of cache) {
    if (k.startsWith(`${doc.key}|`)) {
      cache.delete(k);
      v.then((u) => u && URL.revokeObjectURL(u));
    }
  }
}

/** First page as a PNG for the Home gallery. */
export async function coverPng(doc, width = 360) {
  const p = doc.pages[0];
  if (!p) return null;
  const c = await renderComposite(doc, p, width / displaySize(p).w, { priority: 1, dpr: 1 });
  if (!c) return null;
  const bytes = await canvasToBytes(c, 'image/png');
  c.width = 0;
  return bytes;
}
