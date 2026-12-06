// Shared helpers for unit tests: real pdf-lib, fontkit and pdf.js (Node builds).
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { crc32 } from '../../src/renderer/js/docx.js';
import * as PDFLib from '../../node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.js';
import { DocModel } from '../../src/renderer/js/model.js';

const require = createRequire(import.meta.url);
export const fontkit = require('@cantoo/fontkit');
export { PDFLib };

let pdfjs = null;
export async function pdfjsLib() {
  if (!pdfjs) pdfjs = await import('../../node_modules/pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}

/** A test PDF: `n` pages with "Page i" and a secret line on page 2, a text field and a checkbox. */
export async function makeSample({ n = 3, form = true, outline = true, password = null } = {}) {
  const d = await PDFLib.PDFDocument.create();
  const font = await d.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let i = 1; i <= n; i++) {
    const p = d.addPage([400, 500]);
    p.drawText(`Page ${i}`, { x: 40, y: 440, size: 24, font });
    if (i === 2) p.drawText('SECRET-ACCOUNT-123', { x: 40, y: 300, size: 14, font });
    if (i === 3) p.drawText('Keep this line', { x: 40, y: 300, size: 14, font });
  }
  if (form) {
    const f = d.getForm();
    const t = f.createTextField('name');
    t.addToPage(d.getPage(0), { x: 40, y: 360, width: 200, height: 24 });
    const c = f.createCheckBox('agree');
    c.addToPage(d.getPage(0), { x: 40, y: 320, width: 16, height: 16 });
  }
  if (outline) {
    // One bookmark per page.
    const ctx = d.context;
    const root = ctx.nextRef();
    const refs = d.getPages().map(() => ctx.nextRef());
    d.getPages().forEach((pg, i) => {
      const o = ctx.obj({ Title: PDFLib.PDFHexString.fromText(`Chapter ${i + 1}`), Parent: root, Dest: [pg.ref, 'Fit'] });
      if (i > 0) o.set(PDFLib.PDFName.of('Prev'), refs[i - 1]);
      if (i < refs.length - 1) o.set(PDFLib.PDFName.of('Next'), refs[i + 1]);
      ctx.assign(refs[i], o);
    });
    ctx.assign(root, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
    d.catalog.set(PDFLib.PDFName.of('Outlines'), root);
  }
  if (password) d.encrypt({ userPassword: password, ownerPassword: password });
  return d.save();
}

/** Opens bytes the way the editor does (page sizes from pdf.js) and returns a DocModel. */
export async function modelFrom(bytes, { password = '' } = {}) {
  const pdfjsl = await pdfjsLib();
  const doc = new DocModel({ name: 'test.pdf' });
  const src = doc.addSource(bytes, { password });
  const task = pdfjsl.getDocument({ data: bytes.slice(), password, isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const vp = pg.getViewport({ scale: 1, rotation: 0 });
    doc.pages.push(DocModel.sourcePage(src, i - 1, { w: vp.width, h: vp.height, view: pg.view, baseRot: pg.rotate }));
  }
  await task.destroy();
  return doc;
}

/** Text of every page of a PDF (via pdf.js), plus page count and outline titles. */
export async function readPdf(bytes, password = '') {
  const pdfjsl = await pdfjsLib();
  const task = pdfjsl.getDocument({ data: bytes.slice(), password, isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  const fields = {};
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const tc = await pg.getTextContent();
    const annots = await pg.getAnnotations();
    for (const a of annots) if (a.fieldName) (fields[a.fieldName] ||= []).push({ value: a.fieldValue, type: a.fieldType });
    pages.push({ text: tc.items.map((it) => it.str).join(' '), items: tc.items, rotate: pg.rotate, view: pg.view, annots: annots.map((a) => a.subtype), links: annots.filter((a) => a.subtype === 'Link').map((a) => ({ url: a.url, dest: a.dest, rect: a.rect })) });
  }
  const outline = (await pdf.getOutline()) || [];
  const meta = await pdf.getMetadata();
  await task.destroy();
  return { count: pages.length, pages, outline: outline.map((o) => o.title), fields, meta: meta.info };
}

export function ctxFor(doc, extra = {}) {
  return {
    PDFLib,
    fontkit,
    assets: doc.assets,
    unicodeFont: null,
    loadFont: async () => null,
    // A plain grey picture stands in for the rendered page in tests.
    rasterize: async (page) => ({ bytes: GREY_JPEG, w: page.w, h: page.h }),
    ...extra,
  };
}

// 4×4 grey JPEG
export const GREY_JPEG = Uint8Array.from(Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwAooooA/9k=',
  'base64',
));

/** Minimal ZIP reader for the tests: name → bytes. */
export function unzip(bytes) {
  const b = Buffer.from(bytes);
  const out = new Map();
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error('not a ZIP file');
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('bad ZIP directory');
    const method = b.readUInt16LE(at + 10);
    const crc = b.readUInt32LE(at + 16);
    const size = b.readUInt32LE(at + 20);
    const nameLen = b.readUInt16LE(at + 28);
    const extra = b.readUInt16LE(at + 30);
    const comment = b.readUInt16LE(at + 32);
    const local = b.readUInt32LE(at + 42);
    const name = b.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const lName = b.readUInt16LE(local + 26);
    const lExtra = b.readUInt16LE(local + 28);
    const data = b.subarray(local + 30 + lName + lExtra, local + 30 + lName + lExtra + size);
    const raw = method === 8 ? zlib.inflateRawSync(data) : data;
    if (crc32(raw) !== crc) throw new Error(`bad checksum: ${name}`);
    out.set(name, raw);
    at += 46 + nameLen + extra + comment;
  }
  return out;
}
