// Links, OCR text layer, Word export and crash-recovery storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildPdf } from '../../src/renderer/js/exporter.js';
import { parseLinkTarget, ocrKey } from '../../src/renderer/js/model.js';
import { buildDocx, toParagraphs, zip } from '../../src/renderer/js/docx.js';
import { PDFLib, makeSample, modelFrom, readPdf, ctxFor, unzip } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { Recovery } = require('../../src/main/recovery.js');
const TTF = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 'C:/Windows/Fonts/arial.ttf'].find((f) => fs.existsSync(f));

/** Decoded content streams of the first page. */
async function pageContent(bytes) {
  const d = await PDFLib.PDFDocument.load(bytes);
  const c = d.getPage(0).node.Contents();
  const refs = c instanceof PDFLib.PDFArray ? c.asArray() : [c];
  return refs.map((r) => {
    const st = d.context.lookup(r);
    return Buffer.from(PDFLib.decodePDFRawStream(st).decode()).toString('latin1');
  }).join('\n');
}

test('link targets: web, e-mail and page numbers', () => {
  assert.deepEqual(parseLinkTarget('example.com/a b', 5), { url: 'https://example.com/a%20b' });
  assert.deepEqual(parseLinkTarget('http://x.org', 5), { url: 'http://x.org/' });
  assert.deepEqual(parseLinkTarget('me@mail.de', 5), { url: 'mailto:me@mail.de' });
  assert.deepEqual(parseLinkTarget('3', 5), { page: 3 });
  assert.equal(parseLinkTarget('9', 5), null);
  assert.equal(parseLinkTarget('javascript:alert(1)', 5), null);
  assert.equal(parseLinkTarget('file:///c:/x', 5), null);
  assert.equal(parseLinkTarget('nohost', 5), null);
});

test('links are saved as real link annotations (web and page)', async () => {
  const doc = await modelFrom(await makeSample({ form: false, outline: false }));
  const [p1, , p3] = doc.pages;
  doc.change('links', () => {
    doc.addObject(p1.id, { type: 'link', x: 50, y: 50, w: 100, h: 20, url: 'https://example.com/ü' });
    doc.addObject(p1.id, { type: 'link', x: 50, y: 90, w: 100, h: 20, url: '', target: p3.id });
  });
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  const links = out.pages[0].links;
  assert.equal(links.length, 2);
  assert.equal(links.find((l) => l.url)?.url, 'https://example.com/%C3%BC');
  const internal = links.find((l) => !l.url);
  assert.ok(Array.isArray(internal.dest), 'page link has a destination');
  // A link to a page that was deleted is dropped instead of pointing nowhere.
  doc.change('del', () => doc.deletePages([p3.id]));
  const out2 = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.equal(out2.pages[0].links.length, 1);
});

test('OCR text is saved as invisible, searchable text, except under whiteout', async () => {
  const doc = await modelFrom(await makeSample({ n: 1, form: false, outline: false }));
  const p = doc.pages[0];
  const line = (str, y, words) => ({ str, x: 40, y: y - 10, w: 200, h: 14, base: y, size: 12, par: 1, words });
  doc.addOcr(new Map([[ocrKey(p), { rot: 0, w: p.w, h: p.h, lines: [
    line('Scanned invoice', 200, [{ str: 'Scanned', x: 40, w: 60 }, { str: 'invoice', x: 105, w: 50 }]),
    line('Secret total', 240, [{ str: 'Secret', x: 40, w: 45 }, { str: 'total', x: 90, w: 35 }]),
  ] }]]));
  assert.ok(doc.dirty, 'OCR makes the document unsaved');
  doc.change('whiteout', () => doc.addObject(p.id, { type: 'whiteout', x: 35, y: 225, w: 55, h: 20, fill: '#ffffff' }));
  const bytes = await buildPdf(doc, ctxFor(doc));
  const out = await readPdf(bytes);
  const text = out.pages[0].text;
  assert.ok(text.includes('Scanned') && text.includes('invoice') && text.includes('total'), text);
  assert.ok(!text.includes('Secret'), 'word under whiteout is left out');
  // Stretched to the word's width in the picture.
  const it = out.pages[0].items.find((i) => i.str.includes('invoice'));
  assert.ok(Math.abs(it.transform[4] + it.width - (p.view[0] + 155)) < 1.5, `ends where the word ends (${it.transform[4]} + ${it.width})`);
  assert.ok((await pageContent(bytes)).includes('3 Tr'), 'render mode 3 (invisible)');
});

test('OCR text in Cyrillic uses a Unicode font', { skip: !TTF && 'no TrueType font on this machine' }, async () => {
  const doc = await modelFrom(await makeSample({ n: 1, form: false, outline: false }));
  const p = doc.pages[0];
  doc.addOcr(new Map([[ocrKey(p), { rot: 0, w: p.w, h: p.h, lines: [
    { str: 'Привет мир', x: 40, y: 190, w: 120, h: 14, base: 200, size: 12, par: 1, words: [{ str: 'Привет', x: 40, w: 60 }, { str: 'мир', x: 110, w: 30 }] },
  ] }]]));
  const ttf = new Uint8Array(fs.readFileSync(TTF));
  const out = await readPdf(await buildPdf(doc, ctxFor(doc, { unicodeFont: 'u', loadFont: async () => ttf })));
  assert.ok(out.pages[0].text.includes('Привет') && out.pages[0].text.includes('мир'), out.pages[0].text);
});

test('paragraphs: lines are joined, hyphens mended, headings and columns kept apart', () => {
  const L = (str, x, base, size = 11, more = {}) => ({ str, x, y: base - size, w: str.length * size * 0.5, h: size * 1.2, base, size, bold: false, italic: false, ...more });
  const paras = toParagraphs([
    L('Annual Report', 50, 60, 22, { bold: true }),
    L('This is the first para-', 50, 100),
    L('graph of the report and it', 50, 114),
    L('ends here.', 50, 128),
    L('A second paragraph.', 50, 160),
    L('Added note', 300, 400, 12, { solo: true }),
  ]);
  assert.deepEqual(paras.map((q) => q.text), ['Annual Report', 'This is the first paragraph of the report and it ends here.', 'A second paragraph.', 'Added note']);
  assert.equal(paras[0].bold, true);
  assert.equal(paras[0].size, 22);
});

test('Word export writes a valid .docx with text, sizes and page pictures', async () => {
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  const bytes = await buildDocx([
    { w: 595, h: 842, paragraphs: [{ text: 'Title & <more>', size: 20, bold: true, italic: false }, { text: 'Body text Привет', size: 11, bold: false, italic: true }] },
    { w: 595, h: 842, paragraphs: [], image: { bytes: png, type: 'png' } },
  ], { title: 'My doc' });
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString('hex'), '504b0304');
  const files = unzip(bytes);
  for (const n of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml', 'word/media/page1.png']) assert.ok(files.has(n), n);
  const doc = files.get('word/document.xml').toString('utf8');
  assert.ok(doc.includes('Title &amp; &lt;more&gt;'));
  assert.ok(doc.includes('Body text Привет'));
  assert.ok(doc.includes('<w:sz w:val="40"/>') && doc.includes('<w:b/>') && doc.includes('<w:i/>'));
  assert.ok(doc.includes('<w:br w:type="page"/>'));
  assert.ok(doc.includes('r:embed="rIdImg1"'));
  assert.ok(files.get('word/_rels/document.xml.rels').toString().includes('media/page1.png'));
  assert.ok(files.get('[Content_Types].xml').toString().includes('Extension="png"'));
  assert.deepEqual([...files.get('word/media/page1.png')], [...png]);
});

test('zip: stored and deflated entries round-trip', async () => {
  const big = new TextEncoder().encode('abc'.repeat(5000));
  const files = unzip(await zip([{ name: 'a.txt', bytes: big, deflate: true }, { name: 'ü/b.bin', bytes: Uint8Array.of(1, 2, 3), deflate: false }]));
  assert.equal(files.get('a.txt').toString(), 'abc'.repeat(5000));
  assert.deepEqual([...files.get('ü/b.bin')], [1, 2, 3]);
});

test('recovery storage: write, list, load, prune, drop and clear', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfbot-rec-'));
  try {
    const r = new Recovery(path.join(dir, 'recovery'));
    assert.deepEqual(r.list(), []);
    r.put('d1', JSON.stringify({ name: 'a.pdf', savedAt: 5, pages: 2 }), [{ id: 's1', bytes: Uint8Array.of(1, 2) }, { id: 'a1', bytes: Uint8Array.of(9) }], ['s1', 'a1']);
    r.put('d1', JSON.stringify({ name: 'a.pdf', savedAt: 6, pages: 3 }), [], ['s1']); // picture a1 no longer used
    assert.deepEqual(r.list(), [{ key: 'd1', name: 'a.pdf', savedAt: 6, pages: 3 }]);
    const l = r.load('d1');
    assert.equal(JSON.parse(l.state).pages, 3);
    assert.deepEqual(l.blobs.map((b) => [b.id, [...b.bytes]]), [['s1', [1, 2]]]);
    assert.throws(() => r.put('../x', '{}', [], []));
    assert.throws(() => r.put('d2', '{}', [{ id: '../../evil', bytes: Uint8Array.of(1) }], []));
    // A damaged entry is discarded instead of breaking the list.
    fs.mkdirSync(path.join(dir, 'recovery', 'd3'));
    fs.writeFileSync(path.join(dir, 'recovery', 'd3', 'state.json'), '{broken');
    assert.equal(r.list().length, 1);
    r.drop('d1');
    assert.deepEqual(r.list(), []);
    r.put('d4', '{"name":"b.pdf"}', [], []);
    r.clear();
    assert.deepEqual(r.list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
