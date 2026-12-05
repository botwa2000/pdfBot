import test from 'node:test';
import assert from 'node:assert/strict';
import { DocModel, parseRanges, formatRanges, chunk, displayToNative, nativeToDisplay, objectBox, moveObject, resizeObject } from '../../src/renderer/js/model.js';

const doc3 = () => {
  const d = new DocModel();
  const s = d.addSource(new Uint8Array([1]));
  for (let i = 0; i < 3; i++) d.pages.push(DocModel.sourcePage(s, i, { w: 100, h: 200, view: [0, 0, 100, 200] }));
  return d;
};

test('page ranges', () => {
  assert.deepEqual(parseRanges('1-3, 5', 6), [0, 1, 2, 4]);
  assert.deepEqual(parseRanges('4-', 6), [3, 4, 5]);
  assert.deepEqual(parseRanges('-2', 6), [0, 1]);
  assert.deepEqual(parseRanges('odd', 5), [0, 2, 4]);
  assert.deepEqual(parseRanges('even', 5), [1, 3]);
  assert.deepEqual(parseRanges('all', 2), [0, 1]);
  assert.equal(parseRanges('7', 6), null);
  assert.equal(parseRanges('3-1', 6), null);
  assert.equal(parseRanges('abc', 6), null);
  assert.equal(parseRanges('', 6), null);
  assert.equal(formatRanges([0, 1, 2, 4, 6, 7]), '1-3, 5, 7-8');
  assert.deepEqual(chunk(5, 2), [[0, 1], [2, 3], [4]]);
});

test('undo, redo and the unsaved flag', () => {
  const d = doc3();
  assert.equal(d.dirty, false);
  const ids = d.pages.map((p) => p.id);
  d.change('delete', () => d.deletePages([ids[1]]));
  assert.equal(d.pages.length, 2);
  assert.equal(d.dirty, true);
  assert.equal(d.undo(), 'delete');
  assert.equal(d.pages.length, 3);
  assert.equal(d.dirty, false, 'back to the saved state');
  d.redo();
  assert.equal(d.pages.length, 2);
  d.markSaved();
  assert.equal(d.dirty, false);
  d.undo();
  assert.equal(d.dirty, true);
});

test('typing merges into one undo step', () => {
  const d = doc3();
  const o = d.change('add', () => d.addObject(d.pages[0].id, { type: 'text', x: 0, y: 0, w: 10, h: 10, text: '' }));
  for (const t of ['H', 'He', 'Hel']) d.change('type', () => (d.findObject(o.id).obj.text = t), { merge: `type:${o.id}` });
  assert.equal(d.findObject(o.id).obj.text, 'Hel');
  d.undo();
  assert.equal(d.findObject(o.id).obj.text, '');
  d.undo();
  assert.equal(d.findObject(o.id), null);
});

test('move, duplicate, reverse pages', () => {
  const d = doc3();
  const [a, b, c] = d.pages.map((p) => p.id);
  d.movePages([c], 0);
  assert.deepEqual(d.pages.map((p) => p.id), [c, a, b]);
  d.movePages([c], 3);
  assert.deepEqual(d.pages.map((p) => p.id), [a, b, c]);
  d.movePages([a, b], 3);
  assert.deepEqual(d.pages.map((p) => p.id), [c, a, b]);
  d.reversePages([c, a, b]);
  assert.deepEqual(d.pages.map((p) => p.id), [b, a, c]);
  d.duplicatePages([a]);
  assert.equal(d.pages.length, 4);
  assert.equal(d.pages[2].index, d.pages[1].index);
  assert.notEqual(d.pages[2].id, d.pages[1].id);
});

test('screen ↔ page coordinates for every rotation', () => {
  const p = { w: 100, h: 200, baseRot: 0, rot: 0 };
  for (const rot of [0, 90, 180, 270]) {
    p.rot = rot;
    for (const [x, y] of [[0, 0], [10, 20], [100, 200], [33, 150]]) {
      const d = nativeToDisplay(p, x, y);
      const n = displayToNative(p, d.x, d.y);
      assert.deepEqual([n.x, n.y], [x, y], `rot ${rot}`);
    }
  }
  p.rot = 90; // shown clockwise: page's top-left corner ends up top-right
  assert.deepEqual(nativeToDisplay(p, 0, 0), { x: 200, y: 0 });
});

test('object boxes move and resize', () => {
  const line = { type: 'line', x1: 0, y1: 0, x2: 10, y2: 10, width: 2 };
  moveObject(line, 5, 5);
  assert.deepEqual([line.x1, line.y2], [5, 15]);
  const ink = { type: 'ink', paths: [[[0, 0], [10, 20]]], width: 2 }; // box has 3pt padding
  const b = objectBox(ink);
  resizeObject(ink, { x: b.x, y: b.y, w: b.w, h: b.h }, { x: b.x, y: b.y, w: b.w * 2, h: b.h * 2 });
  assert.deepEqual(ink.paths[0][1].map(Math.round), [23, 43]);
});
