import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPdf } from '../../src/renderer/js/exporter.js';
import { parseOps } from '../../src/renderer/js/textedit.js';
import { PDFLib, makeSample, modelFrom, ctxFor, fontkit, pdfjsLib } from './helpers.mjs';

const { PDFDocument, StandardFonts, PDFName } = PDFLib;

/** Text items of page 1 with their x/y positions. */
async function items(bytes) {
  const pdfjs = await pdfjsLib();
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const tc = await (await pdf.getPage(1)).getTextContent();
  const out = tc.items.filter((i) => i.str.trim()).map((i) => ({ s: i.str, x: Math.round(i.transform[4] * 10) / 10, y: Math.round(i.transform[5]) }));
  await task.destroy();
  return out;
}
const textOf = (its) => its.map((i) => i.s).join(' ');

/** A one-page PDF whose content stream is exactly `ops`, with Helvetica as /F1 (no Widths). */
async function rawPdf(ops, { embedded = null } = {}) {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const page = d.addPage([400, 300]);
  const f = embedded ? await d.embedFont(embedded, { subset: false }) : await d.embedFont(StandardFonts.Helvetica);
  page.node.setFontDictionary(PDFName.of('F1'), f.ref);
  if (embedded) f.encodeText('Keep THIS line and another'); // make sure the glyphs get widths
  const enc = embedded ? (t) => f.encodeText(t).toString() : (t) => `(${t})`;
  const content = typeof ops === 'function' ? ops(enc) : ops;
  page.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(content)));
  return d.save();
}

/** Edits a line: a text object with a cover over the given native rect. */
function editLine(doc, cover, text) {
  const p = doc.pages[0];
  doc.change('edit', () => doc.addObject(p.id, { type: 'text', x: cover.x, y: cover.y, w: 100, h: 20, text, font: 'helv', size: 12, color: '#000000', cover: { ...cover, color: '#ffffff' } }));
}

test('tokenizer handles strings, arrays, dictionaries and inline images', () => {
  const ops = parseOps('/P <</MCID 0>> BDC BT /F1 12 Tf (a\\)b\\(c) Tj [(x) -250 <0041>] TJ ET EMC BI /W 2 /H 1 ID \x00\xff EI Q q 1 0 0 1 5 5 cm Q');
  assert.deepEqual(ops.map((o) => o.op), ['BDC', 'BT', 'Tf', 'Tj', 'TJ', 'ET', 'EMC', 'BI', 'Q', 'q', 'cm', 'Q']);
  assert.equal(ops[3].args[0].v, 'a)b(c');
  assert.equal(ops[4].args[0].v[2].v, '\x00A');
});

test('editing a line removes the original words from the file (standard font)', async () => {
  const doc = await modelFrom(await makeSample({ n: 1, form: false, outline: false }));
  // "Page 1" is drawn at baseline y = 440 (PDF) → 60 from the top, 24 pt.
  editLine(doc, { x: 38, y: 38, w: 90, h: 28 }, 'Chapter One');
  const its = await items(await buildPdf(doc, ctxFor(doc)));
  const t = textOf(its);
  assert.ok(t.includes('Chapter One'), t);
  assert.ok(!t.includes('Page 1'), `old text still in file: ${t}`);
});

test('only glyphs inside the edited area go; the rest keep their exact positions', async () => {
  const bytes = await rawPdf('BT /F1 20 Tf 1 0 0 1 40 200 Tm (Keep THIS) Tj (+tail) Tj ET BT /F1 12 Tf 40 100 Td (Other line) Tj ET');
  const before = await items(bytes);
  const doc = await modelFrom(bytes);
  // Cover only "THIS": it starts after "Keep " (Helvetica: K 667, e 556, e 556, p 556, space 278 → 52.3 pt at 20 pt).
  editLine(doc, { x: 40 + 52, y: 300 - 222, w: 46, h: 28 }, 'THAT');
  const after = await items(await buildPdf(doc, ctxFor(doc)));
  const t = textOf(after);
  assert.ok(!t.includes('THIS'), t);
  assert.ok(t.includes('Keep') && t.includes('THAT') && t.includes('Other line') && t.includes('+tail'), t);
  const x = (its, s) => its.find((i) => i.s.includes(s))?.x;
  assert.equal(x(after, 'Keep'), x(before, 'Keep'));
  assert.equal(x(after, 'Other'), x(before, 'Other'));
  // "+tail" is drawn right after the removed word: it must not slide left.
  // Helvetica widths: "Keep THIS" = 4893/1000 em → 97.86 pt at 20 pt.
  const expected = x(before, 'Keep') + 97.86;
  assert.ok(Math.abs(x(after, '+tail') - expected) < 0.3, `${x(after, '+tail')} vs ${expected}`);
});

test("TJ kerning, ' and \" operators and nested graphics state", async () => {
  const bytes = await rawPdf('q 1 0 0 1 10 0 cm BT /F1 14 Tf 16 TL 30 250 Td [(Sec) -40 (ret) 120 ( line)] TJ (Next line) \' 2 1 (Third line) " ET Q');
  const doc = await modelFrom(bytes);
  // First line: baseline y = 250 → 50 from top; x starts at 40 (cm + Td).
  editLine(doc, { x: 38, y: 34, w: 120, h: 22 }, 'Public line');
  const t = textOf(await items(await buildPdf(doc, ctxFor(doc))));
  assert.ok(!/Sec|ret/.test(t), t);
  assert.ok(t.includes('Next line') && t.includes('Third line') && t.includes('Public line'), t);
});

const TTF = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 'C:/Windows/Fonts/arial.ttf'].find((f) => fs.existsSync(f));
test('embedded TrueType (Type0 / Identity-H) text is removed too', { skip: !TTF && 'no TrueType font on this machine' }, async () => {
  const bytes = await rawPdf((enc) => `BT /F1 18 Tf 40 220 Td ${enc('Keep THIS line')} Tj 0 -40 Td ${enc('and another')} Tj ET`, { embedded: fs.readFileSync(TTF) });
  const doc = await modelFrom(bytes);
  editLine(doc, { x: 38, y: 300 - 238, w: 200, h: 26 }, 'Replaced');
  const t = textOf(await items(await buildPdf(doc, ctxFor(doc))));
  assert.ok(!t.includes('Keep THIS'), t);
  assert.ok(t.includes('and another') && t.includes('Replaced'), t);
});

test('deleting an edited line brings the original back (nothing is removed)', async () => {
  const doc = await modelFrom(await makeSample({ n: 1, form: false, outline: false }));
  editLine(doc, { x: 38, y: 38, w: 90, h: 28 }, 'Chapter One');
  doc.undo();
  const t = textOf(await items(await buildPdf(doc, ctxFor(doc))));
  assert.ok(t.includes('Page 1'), t);
});
