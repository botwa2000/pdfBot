import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildPdf } from '../../src/renderer/js/exporter.js';
import { DocModel } from '../../src/renderer/js/model.js';
import { PDFLib, makeSample, modelFrom, readPdf, ctxFor, GREY_JPEG } from './helpers.mjs';

const has = (s, sub) => s.replace(/\s+/g, '').includes(sub.replace(/\s+/g, ''));

test('saving an unchanged document keeps pages, form fields and bookmarks', async () => {
  const doc = await modelFrom(await makeSample());
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.equal(out.count, 3);
  assert.ok(has(out.pages[0].text, 'Page 1'));
  assert.deepEqual(out.outline, ['Chapter 1', 'Chapter 2', 'Chapter 3']);
  assert.ok(out.fields.name && out.fields.agree);
  assert.equal(out.meta.Producer, 'BoniPDF');
});

test('reorder, rotate, duplicate and delete pages', async () => {
  const doc = await modelFrom(await makeSample());
  const [a, b, c] = doc.pages.map((p) => p.id);
  doc.change('ops', () => {
    doc.movePages([c], 0); // 3,1,2
    doc.rotatePages([a], 90);
    doc.duplicatePages([a]); // 3,1,1',2
    doc.deletePages([b]); // 3,1,1'
  });
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.equal(out.count, 3);
  assert.ok(has(out.pages[0].text, 'Page 3'));
  assert.ok(has(out.pages[1].text, 'Page 1'));
  assert.ok(has(out.pages[2].text, 'Page 1'));
  assert.equal(out.pages[1].rotate, 90);
  assert.equal(out.pages[2].rotate, 90);
  // Bookmark to the deleted page no longer points anywhere; the others still exist.
  assert.ok(out.outline.includes('Chapter 1') && out.outline.includes('Chapter 3'));
});

test('deleting pages makes the file smaller (removed content is not kept)', async () => {
  // Big page content so the difference is obvious.
  const d = await PDFLib.PDFDocument.create();
  const font = await d.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let i = 0; i < 4; i++) {
    const p = d.addPage([400, 500]);
    for (let k = 0; k < 400; k++) p.drawText(`line ${k} of page ${i} ${'x'.repeat(30)}`, { x: 10, y: 10 + (k % 48) * 10, size: 8, font });
  }
  const bytes = await d.save();
  const doc = await modelFrom(bytes);
  const full = await buildPdf(doc, ctxFor(doc));
  doc.change('del', () => doc.deletePages(doc.pages.slice(1).map((p) => p.id)));
  const one = await buildPdf(doc, ctxFor(doc));
  assert.ok(one.length < full.length / 2, `${one.length} should be far smaller than ${full.length}`);
  const out = await readPdf(one);
  assert.equal(out.count, 1);
  assert.ok(!has(new TextDecoder('latin1').decode(one), 'of page 2'));
});

test('added text, shapes, ink, highlight, stamp, picture and note are written', async () => {
  const doc = await modelFrom(await makeSample({ form: false, outline: false }));
  const pid = doc.pages[0].id;
  const asset = doc.addAsset({ bytes: GREY_JPEG, type: 'jpg', w: 4, h: 4 });
  doc.change('add', () => {
    doc.addObject(pid, { type: 'text', x: 50, y: 100, w: 200, h: 20, text: 'Hello BoniPDF\nSecond line', font: 'helv', size: 14, color: '#2563eb', bold: true });
    doc.addObject(pid, { type: 'rect', x: 20, y: 20, w: 100, h: 50, stroke: '#ff0000', fill: '#00ff00', width: 2 });
    doc.addObject(pid, { type: 'ellipse', x: 150, y: 20, w: 80, h: 40, stroke: '#0000ff', fill: null, width: 3 });
    doc.addObject(pid, { type: 'arrow', x1: 10, y1: 200, x2: 200, y2: 260, stroke: '#000000', width: 2 });
    doc.addObject(pid, { type: 'line', x1: 10, y1: 300, x2: 200, y2: 300, stroke: '#000000', width: 1 });
    doc.addObject(pid, { type: 'ink', paths: [[[10, 10], [20, 30], [40, 35], [60, 20]]], stroke: '#ff00ff', width: 3 });
    doc.addObject(pid, { type: 'highlight', rects: [{ x: 40, y: 40, w: 100, h: 24 }], color: '#ffeb3b' });
    doc.addObject(pid, { type: 'underline', rects: [{ x: 40, y: 40, w: 100, h: 24 }], color: '#ff0000' });
    doc.addObject(pid, { type: 'strike', rects: [{ x: 40, y: 40, w: 100, h: 24 }], color: '#ff0000' });
    doc.addObject(pid, { type: 'stamp', x: 200, y: 350, w: 150, h: 50, text: 'APPROVED', sub: 'by Test', color: '#2e7d32' });
    doc.addObject(pid, { type: 'image', x: 300, y: 400, w: 40, h: 40, asset });
    doc.addObject(pid, { type: 'whiteout', x: 300, y: 20, w: 40, h: 20 });
    doc.addObject(pid, { type: 'note', x: 360, y: 10, text: 'Check this', author: 'QA', color: '#f5c400' });
  });
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  const t = out.pages[0].text;
  assert.ok(has(t, 'Hello BoniPDF'), t);
  assert.ok(has(t, 'Second line'));
  assert.ok(has(t, 'APPROVED'));
  assert.ok(out.pages[0].annots.includes('Text'), 'sticky note is a real PDF comment');
});

test('text on a rotated page and characters outside the standard fonts', async () => {
  const doc = await modelFrom(await makeSample({ form: false, outline: false }));
  const p = doc.pages[0];
  doc.change('rot', () => {
    doc.rotatePages([p.id], 90);
    doc.addObject(p.id, { type: 'text', x: 100, y: 100, w: 20, h: 120, orient: 90, text: 'Grüße Ωmega', font: 'helv', size: 12, color: '#000000' });
  });
  const bytes = await buildPdf(doc, ctxFor(doc));
  const out = await readPdf(bytes);
  assert.equal(out.pages[0].rotate, 90);
  // Without a Unicode system font, unsupported letters become "?" instead of failing.
  assert.ok(has(out.pages[0].text, 'Grüße ?mega'), out.pages[0].text);
});

test('form values are filled in and can be flattened', async () => {
  const doc = await modelFrom(await makeSample());
  doc.change('form', () => {
    doc.forms.name = 'Ada Lovelace';
    doc.forms.agree = true;
  });
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.equal(out.fields.name[0].value, 'Ada Lovelace');
  assert.equal(out.fields.agree[0].value, 'Yes');
  doc.change('flat', () => (doc.flattenForms = true));
  const flat = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.equal(Object.keys(flat.fields).length, 0);
  assert.ok(has(flat.pages[0].text, 'Ada Lovelace'));
});

test('redaction removes the text under the box from the file', async () => {
  const doc = await modelFrom(await makeSample({ form: false }));
  const p2 = doc.pages[1];
  doc.change('redact', () => doc.addObject(p2.id, { type: 'redact', x: 30, y: 180, w: 250, h: 30 }));
  const bytes = await buildPdf(doc, ctxFor(doc), { objectStreams: false });
  const out = await readPdf(bytes);
  assert.equal(out.count, 3);
  assert.ok(!has(out.pages[1].text, 'SECRET'), 'redacted page has no text left');
  assert.ok(has(out.pages[2].text, 'Keep this line'), 'other pages keep their text');
  // The words must not be anywhere in the file, not even in unused objects.
  const raw = await (async () => {
    const d = await PDFLib.PDFDocument.load(bytes);
    let all = '';
    for (const [, obj] of d.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFLib.PDFRawStream) {
        try {
          all += new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(obj).decode());
        } catch {
          all += new TextDecoder('latin1').decode(obj.contents);
        }
      }
    }
    return all;
  })();
  assert.ok(!raw.includes('SECRET'), 'secret text is gone from every stream');
  assert.ok(out.outline.includes('Chapter 2'), 'bookmark now points at the redacted page');
});

test('merge pages from two files and insert a blank page', async () => {
  const doc = await modelFrom(await makeSample({ n: 2, form: false }));
  const other = await makeSample({ n: 2, form: true, outline: false });
  const src = doc.addSource(other, { name: 'other.pdf' });
  doc.change('merge', () => {
    doc.insertPages([DocModel.sourcePage(src, 1, { w: 400, h: 500, view: [0, 0, 400, 500] })], 1);
    doc.insertPages([DocModel.blankPage(595.28, 841.89)], 3);
  });
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.equal(out.count, 4);
  assert.ok(has(out.pages[0].text, 'Page 1'));
  assert.ok(has(out.pages[1].text, 'Page 2'));
  assert.ok(has(out.pages[2].text, 'Page 2'));
  assert.equal(out.pages[3].text.trim(), '');
  assert.equal(Math.round(out.pages[3].view[2]), 595);
});

test('extract only some pages', async () => {
  const doc = await modelFrom(await makeSample());
  const bytes = await buildPdf(doc, ctxFor(doc), { pageIds: [doc.pages[2].id, doc.pages[0].id] });
  const out = await readPdf(bytes);
  assert.equal(out.count, 2);
  assert.ok(has(out.pages[0].text, 'Page 3'));
});

test('password protection, opening protected files and removing the password', async () => {
  // Throwaway passwords made up for this run (nothing secret lives in the repository).
  const [first, second, owner] = [0, 1, 2].map(() => randomUUID());
  const protectedBytes = await makeSample({ password: first });
  await assert.rejects(readPdf(protectedBytes));
  const doc = await modelFrom(protectedBytes, { password: first });
  doc.security = { userPassword: second, ownerPassword: owner, permissions: { printing: 'highResolution', copying: false } };
  const again = await buildPdf(doc, ctxFor(doc));
  await assert.rejects(readPdf(again, first));
  const out = await readPdf(again, second);
  assert.equal(out.count, 3);
  const plain = await buildPdf(doc, ctxFor(doc), { security: false });
  assert.equal((await readPdf(plain)).count, 3);
});

test('watermark, page numbers and edited bookmarks', async () => {
  const doc = await modelFrom(await makeSample());
  doc.change('wm', () => {
    doc.watermark = { text: 'CONFIDENTIAL', size: 40, color: '#ff0000', opacity: 0.2, angle: 45, pages: 'all' };
    doc.headerFooter = { footer: { right: 'Page {page} of {pages}' }, header: { left: '{title}' }, size: 9, pages: '2-' };
    doc.meta.title = 'Quarterly report';
    doc.bookmarks = [{ title: 'Intro', pageId: doc.pages[0].id, children: [{ title: 'Detail', pageId: doc.pages[1].id }] }, { title: 'End', pageId: doc.pages[2].id }];
  });
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.ok(has(out.pages[0].text, 'CONFIDENTIAL'));
  assert.ok(!has(out.pages[0].text, 'Page 1 of 3'), 'numbers only from page 2');
  assert.ok(has(out.pages[1].text, 'Page 2 of 3'));
  assert.ok(has(out.pages[2].text, 'Quarterly report'));
  assert.deepEqual(out.outline, ['Intro', 'End']);
  assert.equal(out.meta.Title, 'Quarterly report');
});

test('crop box is applied', async () => {
  const doc = await modelFrom(await makeSample({ form: false }));
  doc.change('crop', () => (doc.pages[0].crop = { x: 10, y: 20, w: 200, h: 300 }));
  const out = await readPdf(await buildPdf(doc, ctxFor(doc)));
  assert.deepEqual(out.pages[0].view.map(Math.round), [10, 180, 210, 480]);
});
