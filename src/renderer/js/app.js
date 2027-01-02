// BoniPDF window: routing, headers, open-document list, shortcuts, drag & drop.
import { icon } from './icons.js';
import { $, $$, esc, api, toast, busy, confirmBox, modal, plus, loadPlus, plusBox, plural, debounce, store, save, baseName, isMac } from './util.js';
import { showMenu, closeMenu } from './menu.js';
import { DocModel, displaySize } from './model.js';
import { session, onSession, emitSession, initFonts, openResults, addDoc, closeDoc, saveDoc, saveDocAs, exportImages, exportText, exportWord, recognizeDoc, pagesWithoutText, printDoc, pagesFromPdf, pagesFromImages, friendly, buildBytes, docFromBytes } from './docs.js';
import { Editor, TOOLS } from './editor.js';
import { initProps, renderProps } from './props.js';
import { Organizer } from './organizer.js';
import { Home } from './home.js';
import { Tools } from './tools.js';
import { offerRecovery, startAutosave, autosave } from './recovery.js';
import { signatureDialog, customStampDialog, watermarkDialog, headerFooterDialog, propertiesDialog, protectDialog, exportImagesDialog, insertPdfDialog, blankPageDialog, ocrDialog } from './dialogs.js';
import { pageOcr } from './ocr.js';
import { introduce } from './slides.js';

const state = {
  route: 'home', // home | favorites | doc | tool | settings
  tool: null,
  mode: 'edit', // edit | organize (for the active document)
  homeSel: [],
};

// ------------------------------------------------------------------ error reporting
window.addEventListener('error', (e) => api.log(`${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => {
  const err = e.reason;
  if (err?.cancelled) return;
  api.log(`unhandled: ${err?.stack || err}`);
  toast(`Something went wrong: ${friendly(err)}`);
});

// ------------------------------------------------------------------ static icons
for (const el of $$('[data-icon]')) el.innerHTML = icon(el.dataset.icon, +(el.dataset.size || 18));

// ------------------------------------------------------------------ views
const views = {
  home: $('#view-home'),
  editor: $('#view-editor'),
  organize: $('#view-organize'),
  page: $('#view-page'),
};

const home = new Home(views.home, {
  open: (ids) => openRecent(ids),
  tool: (id) => (id === 'open' ? openPicker() : go('tool', { tool: id })),
  contextMenu: (pt, ids) => recentMenu(pt, ids),
  selectionChanged: (ids) => {
    state.homeSel = ids;
    updateHomeSelbar();
  },
});

const editor = new Editor(views.editor, {
  propsChanged: () => renderProps(editor, propsHooks),
  headerChanged: () => updateHeader(),
  openSignature: () => addSignature(),
  openStampDialog: async () => {
    const s = await customStampDialog();
    if (s) editor.placeStamp(s);
  },
  recognize: (ids) => recognizeText(active(), ids),
});

const propsHooks = {
  extract: (ids) => extractPages(active(), ids),
  action: (name) => docAction(name),
};

const organizer = new Organizer(views.organize, {
  edit: (i) => {
    setMode('edit');
    editor.goTo(i);
  },
  extract: (ids) => extractPages(active(), ids),
  insertMenu: (anchor, at) => insertMenu(anchor, at),
  insertBlank: (at) => insertBlank(at),
  print: (ids) => printDoc(active(), ids),
  exportImages: (ids) => exportPictures(active(), ids),
  headerChanged: () => updateHeader(),
});

const tools = new Tools(views.page, {
  openDoc: (doc, mode = 'edit') => showDoc(doc, mode),
});

const active = () => session.active;

// ------------------------------------------------------------------ routing
function go(route, { base, tool } = {}) {
  closeMenu();
  if (route === 'home' && base === 'favorites') route = 'favorites';
  state.route = route;
  state.tool = tool || null;
  const isHome = route === 'home' || route === 'favorites';
  views.home.hidden = !isHome;
  views.editor.hidden = !(route === 'doc' && state.mode === 'edit');
  views.organize.hidden = !(route === 'doc' && state.mode === 'organize');
  views.page.hidden = !(route === 'tool' || route === 'settings');
  $('#tb-home').hidden = !isHome;
  $('#tb-editor').hidden = route !== 'doc';
  $('#tb-page').hidden = !(route === 'tool' || route === 'settings');
  if (isHome) {
    home.setBase(route === 'favorites' ? 'favorites' : 'recent');
    home.load();
  } else {
    home.setSel([]);
  }
  if (route === 'tool') tools.show(tool);
  if (route === 'settings') renderSettings();
  if (route !== 'doc') {
    session.active = null;
    emitSession();
  }
  updateNav();
  updateHeader();
  views.page.scrollTop = 0;
}

function updateNav() {
  for (const b of $$('.sidebar [data-route]')) {
    let on = false;
    if (b.dataset.route === 'home') on = (b.dataset.base === 'favorites') === (state.route === 'favorites') && (state.route === 'home' || state.route === 'favorites');
    else if (b.dataset.route === 'tool') on = state.route === 'tool' && state.tool === b.dataset.tool;
    else on = b.dataset.route === state.route;
    b.classList.toggle('active', on);
  }
  renderDocList();
}

function renderDocList() {
  const list = $('#nav-docs');
  $('#nav-docs-group').hidden = !session.docs.length;
  list.innerHTML = session.docs.map((d, i) => `<div class="nav-item doc-item${d === session.active && state.route === 'doc' ? ' active' : ''}" data-doc="${i}" role="button" tabindex="0" title="${esc(d.name)}">
      <span data-icon-doc>${icon('file', 18)}</span><span class="label">${esc(d.name.replace(/\.pdf$/i, ''))}</span>${d.dirty ? '<i class="dirty-dot" title="Unsaved changes"></i>' : ''}
      <button class="doc-x" data-close="${i}" aria-label="Close ${esc(d.name)}" title="Close">${icon('x', 14)}</button></div>`).join('');
}

$('#nav-docs').addEventListener('click', (e) => {
  const x = e.target.closest('[data-close]');
  if (x) {
    e.stopPropagation();
    return closeDocument(session.docs[+x.dataset.close]);
  }
  const it = e.target.closest('[data-doc]');
  if (it) showDoc(session.docs[+it.dataset.doc]);
});
$('#nav-docs').addEventListener('keydown', (e) => {
  const it = e.target.closest('[data-doc]');
  if (it && e.key === 'Enter') showDoc(session.docs[+it.dataset.doc]);
});
$('#nav-docs').addEventListener('auxclick', (e) => {
  const it = e.target.closest('[data-doc]');
  if (it && e.button === 1) closeDocument(session.docs[+it.dataset.doc]);
});

for (const b of $$('.sidebar [data-route]')) {
  b.addEventListener('click', () => go(b.dataset.route, { base: b.dataset.base, tool: b.dataset.tool }));
}
$('#nav-open').onclick = () => openPicker();

// ------------------------------------------------------------------ documents
function showDoc(doc, mode = null) {
  if (!doc) return;
  closeMenu();
  session.active = doc;
  if (mode) state.mode = mode;
  else state.mode = doc.lastMode || 'edit';
  state.route = 'doc';
  views.home.hidden = true;
  views.page.hidden = true;
  $('#tb-home').hidden = true;
  $('#tb-page').hidden = true;
  $('#tb-editor').hidden = false;
  applyMode();
  emitSession();
  updateNav();
  updateHeader();
}

function applyMode() {
  const doc = active();
  if (!doc) return;
  doc.lastMode = state.mode;
  const edit = state.mode === 'edit';
  views.editor.hidden = !edit;
  views.organize.hidden = edit;
  if (edit) editor.open(doc);
  else {
    editor.stopEditing?.();
    organizer.open(doc);
  }
  for (const b of $$('#seg-mode button')) b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode));
}

function setMode(mode) {
  if (state.mode === mode && state.route === 'doc') return;
  state.mode = mode;
  applyMode();
  updateHeader();
}

for (const b of $$('#seg-mode button')) b.onclick = () => setMode(b.dataset.mode);

async function openPicker() {
  const results = await api.pick({ kinds: 'both', multi: true, title: 'Open PDFs or pictures' });
  await openFiles(results);
}

async function openFiles(results) {
  if (!results?.length) return;
  const docs = await busy('Opening…', () => openResults(results));
  if (docs.length) showDoc(docs[docs.length - 1]);
  if (docs.length > 1) toast(`Opened ${plural(docs.length, 'document')}`);
}

async function openRecent(ids) {
  const results = [];
  for (const id of ids) {
    const already = session.docs.find((d) => d.fileId === id);
    if (already) {
      if (ids.length === 1) return showDoc(already);
      continue;
    }
    const r = await api.openRecent(id);
    if (r?.error) {
      toast(`Couldn't open: ${r.error}`, { action: { label: 'Remove from list', run: () => api.removeRecent([id]).then(() => home.load()) } });
      continue;
    }
    results.push(r);
  }
  await openFiles(results);
}

async function closeDocument(doc, { force = false } = {}) {
  if (!doc) return true;
  if (doc.dirty && !force) {
    const choice = await saveChoice(doc);
    if (choice === 'cancel') return false;
    if (choice === 'save' && !(await saveDoc(doc))) return false;
  }
  const i = session.docs.indexOf(doc);
  const wasActive = session.active === doc;
  if (editor.doc === doc) editor.close();
  if (organizer.doc === doc) organizer.doc = null;
  await closeDoc(doc);
  if (wasActive) {
    const next = session.docs[Math.min(i, session.docs.length - 1)];
    if (next) showDoc(next);
    else go('home');
  } else updateNav();
  return true;
}

function saveChoice(doc) {
  return new Promise((resolve) => {
    const dlg = $('#savechoice');
    $('#sc-title').textContent = `Save changes to “${doc.name}”?`;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      dlg.close();
      resolve(v);
    };
    $('#sc-save').onclick = () => finish('save');
    $('#sc-discard').onclick = () => finish('discard');
    $('#sc-cancel').onclick = () => finish('cancel');
    dlg.onclose = () => finish('cancel');
    dlg.showModal();
    $('#sc-save').focus();
  });
}

async function doSave(doc = active(), as = false) {
  if (!doc) return;
  editor.stopEditing?.();
  try {
    if (as) await saveDocAs(doc);
    else await saveDoc(doc);
  } catch (e) {
    toast(`Couldn't save: ${friendly(e)}`);
    api.log(`save: ${e?.stack || e}`);
  }
  updateHeader();
  renderDocList();
}

async function extractPages(doc, ids) {
  if (!doc || !ids?.length) return;
  const n = ids.length;
  const name = `${baseName(doc.name)} - ${n === 1 ? `page ${doc.pageIndex(ids[0]) + 1}` : `${n} pages`}.pdf`;
  const choice = await modal({
    title: `Extract ${plural(n, 'page')}`,
    ok: 'Continue',
    build: (body) => {
      body.innerHTML = `<p class="muted">The pages stay in this document too.</p>
        <label class="radio"><input type="radio" name="ex" value="save" checked> Save them as a new PDF file</label>
        <label class="radio"><input type="radio" name="ex" value="open"> Open them as a new document to keep editing</label>`;
    },
    onOk: (body) => $('input[name=ex]:checked', body).value,
  });
  if (choice === 'save') {
    const old = doc.name;
    doc.name = name;
    try {
      await saveDocAs(doc, { copy: true, opts: { pageIds: ids } });
    } finally {
      doc.name = old;
    }
  } else if (choice === 'open') {
    const bytes = await busy('Extracting…', () => buildBytes(doc, { pageIds: ids, security: false }));
    const d = await docFromBytes(bytes, name);
    showDoc(d, 'edit');
  }
}

async function exportPictures(doc, ids = null) {
  const o = await exportImagesDialog(doc, ids);
  if (o) await exportImages(doc, o);
}

async function insertBlank(at) {
  const doc = active();
  if (!doc) return;
  const ref = doc.pages[Math.max(0, Math.min(doc.pages.length - 1, at - 1))];
  const r = await blankPageDialog(ref ? displaySize(ref) : { w: 595.28, h: 841.89 });
  if (!r) return;
  const pages = Array.from({ length: r.n }, () => DocModel.blankPage(r.w, r.h));
  doc.change(r.n > 1 ? `Insert ${r.n} blank pages` : 'Insert blank page', () => doc.insertPages(pages, at));
  if (state.mode === 'edit') editor.goTo(at);
  toast(`${plural(r.n, 'blank page')} inserted`);
}

async function insertFromFile(at) {
  const doc = active();
  const results = await api.pick({ kinds: 'both', multi: true, remember: false, title: 'Insert pages from' });
  if (!results?.length) return;
  let added = 0;
  let pos = at;
  for (const r of results) {
    if (r.error) {
      toast(`${r.name}: ${r.error}`);
      continue;
    }
    try {
      let pages;
      if (r.kind === 'pdf') {
        pages = await pagesFromPdf(doc, r.bytes, r.name);
        if (pages.length > 1) {
          const idx = await insertPdfDialog(r.name, pages.length);
          if (!idx) continue;
          pages = idx.map((i) => pages[i]);
        }
      } else {
        const ref = doc.pages[Math.max(0, pos - 1)];
        const ds = ref ? displaySize(ref) : null;
        const fit = ds && Math.abs(ds.w - 612) < 3 && Math.abs(ds.h - 792) < 3 ? 'letter' : 'a4';
        pages = await pagesFromImages(doc, [r], { fit, margin: 24 });
      }
      const p = pages;
      const where = pos;
      doc.change(p.length > 1 ? `Insert ${p.length} pages` : 'Insert page', () => doc.insertPages(p, where));
      pos += p.length;
      added += p.length;
    } catch (e) {
      if (!e.cancelled) toast(`Couldn't insert ${r.name}: ${friendly(e)}`);
    }
  }
  if (added) {
    toast(`${plural(added, 'page')} inserted`);
    if (state.mode === 'edit') editor.goTo(at);
  }
}

function insertMenu(anchor, at) {
  showMenu(anchor, [
    { label: 'Blank page…', icon: 'blank', run: () => insertBlank(at) },
    { label: 'Pages from a PDF or pictures…', icon: 'merge', run: () => insertFromFile(at) },
    { label: 'Picture on the page', icon: 'image', disabled: state.mode !== 'edit', run: () => editor.insertImage() },
  ]);
}

async function addSignature() {
  const url = await signatureDialog();
  if (url) await editor.placeSignature(url);
}

/** OCR: asks for languages and pages, then reads the text of the scanned ones. */
async function recognizeText(doc, pageIds = null) {
  if (!doc) return;
  const o = await ocrDialog(doc, pageIds);
  if (!o) return;
  let pages = o.pageIds.map((id) => doc.page(id)).filter(Boolean);
  if (o.skipText) pages = await pagesWithoutText(doc, pages);
  if (!pages.length) {
    toast('These pages already have text. Untick “Skip pages that already have text” to read them anyway.', { ms: 6000 });
    return;
  }
  if (!plus.full) {
    const max = plus.free.ocrPages;
    const room = Math.max(0, max - doc.pages.filter((p) => pageOcr(doc, p) && !pages.includes(p)).length);
    if (pages.length > room) {
      const part = room ? `Only recognize ${plural(room, 'page')}` : null;
      if (!(await plusBox({ title: 'Recognize longer documents', message: `The free version recognizes the text of up to ${max} pages per document. With BoniPDF Plus there is no limit.`, part }))) return;
      pages = pages.slice(0, room);
    }
  }
  try {
    const n = await recognizeDoc(doc, pages, o.langs);
    if (n) toast(`Recognized the text of ${plural(n, 'page')}. You can now search, select and edit it.`, { ms: 6000 });
    else toast('Text recognition stopped');
  } catch (e) {
    console.warn('ocr failed', e);
    toast(`Text recognition failed: ${friendly(e)}`);
  }
}

/** The document as a Word file; the free version does the first pages. */
async function toWord(doc) {
  const max = plus.full ? Infinity : plus.free.wordPages;
  if (doc.pages.length > max && !(await plusBox({ title: 'Longer documents to Word', message: `The free version turns up to ${max} pages into a Word file. With BoniPDF Plus there is no limit.`, part: `Only the first ${max} pages` }))) return;
  try {
    await exportWord(doc, { max });
  } catch (e) {
    toast(`Couldn't create the Word file: ${friendly(e)}`);
  }
}

async function docAction(name) {
  const doc = active();
  if (!doc) return;
  // What is already in the document can always be changed or removed.
  if (!plus.full && ((name === 'watermark' && !doc.watermark) || (name === 'headerFooter' && !doc.headerFooter))) {
    return void plusBox({ title: name === 'watermark' ? 'Watermarks' : 'Headers, footers and page numbers', message: 'This is part of BoniPDF Plus. Editing, signing, merging, splitting and passwords stay free.' });
  }
  if (name === 'organize') return setMode('organize');
  if (name === 'watermark') {
    const r = await watermarkDialog(doc);
    if (r === 'remove') doc.change('Remove watermark', () => (doc.watermark = null));
    else if (r) doc.change('Watermark', () => (doc.watermark = r));
  } else if (name === 'headerFooter') {
    const r = await headerFooterDialog(doc);
    if (r === 'remove') doc.change('Remove header & footer', () => (doc.headerFooter = null));
    else if (r) doc.change('Header & footer', () => (doc.headerFooter = r));
  } else if (name === 'properties') {
    const r = await propertiesDialog(doc);
    if (r) doc.change('Document properties', () => (doc.meta = { ...doc.meta, ...r }));
  } else if (name === 'protect') {
    const r = await protectDialog(doc);
    if (r === 'remove') {
      doc.change('Remove password', () => (doc.security = null));
      toast('The password will be removed when you save');
    } else if (r) {
      doc.change('Password', () => (doc.security = r));
      toast('The password will be added when you save');
    }
  }
}

// ------------------------------------------------------------------ headers
function updateHeader() {
  const doc = active();
  if (state.route === 'tool' || state.route === 'settings') {
    $('#tb-page-title').textContent = state.route === 'settings' ? 'Settings' : 'Tools';
  }
  if (!doc || state.route !== 'doc') return;
  $('#doc-name').textContent = doc.name;
  $('#doc-name').title = doc.name;
  const bits = [plural(doc.pages.length, 'page')];
  if (doc.readOnly) bits.push('read-only');
  if (doc.security) bits.push('protected');
  bits.push(doc.dirty ? 'unsaved changes' : doc.fileId ? 'saved' : 'not saved yet');
  $('#doc-status').textContent = bits.join(' · ');
  $('#doc-status').classList.toggle('unsaved', doc.dirty);
  const u = doc.undoStack[doc.undoStack.length - 1];
  const r = doc.redoStack[doc.redoStack.length - 1];
  $('#btn-undo').disabled = !u;
  $('#btn-undo').title = u ? `Undo ${u.label} (Ctrl+Z)` : 'Nothing to undo';
  $('#btn-redo').disabled = !r;
  $('#btn-redo').title = r ? `Redo ${r.label} (Ctrl+Y)` : 'Nothing to redo';
  $('#btn-save').classList.toggle('pulse', doc.dirty);
  $('#btn-find').hidden = state.mode !== 'edit';
  $('#btn-find').setAttribute('aria-pressed', String(!!editor.find?.open));
  $('#btn-panels').hidden = state.mode !== 'edit';
}

$('#btn-undo').onclick = () => undo();
$('#btn-redo').onclick = () => redo();
$('#btn-save').onclick = () => doSave();
$('#btn-print').onclick = () => active() && printDoc(active());
$('#btn-find').onclick = () => {
  editor.toggleFind();
  updateHeader();
};
$('#btn-panels').onclick = (e) => showMenu(e.currentTarget, [
  { label: 'Pages sidebar', icon: 'pages', checked: editor.leftOpen, run: () => editor.toggleLeft() },
  { label: 'Properties panel', icon: 'settings', checked: editor.propsOpen, run: () => editor.toggleProps() },
], { align: 'right' });
$('#btn-more').onclick = (e) => moreMenu(e.currentTarget);
$('#btn-close-doc').onclick = () => closeDocument(active());

function undo() {
  const d = active();
  if (!d) return;
  editor.stopEditing?.();
  const l = d.undo();
  if (l) toast(`Undid ${l}`);
}

function redo() {
  const d = active();
  if (!d) return;
  const l = d.redo();
  if (l) toast(`Redid ${l}`);
}

function moreMenu(anchor) {
  const doc = active();
  if (!doc) return;
  showMenu(anchor, [
    { head: 'File' },
    { label: 'Save as…', icon: 'save', sub: 'Ctrl+Shift+S', run: () => doSave(doc, true) },
    { label: 'Save a copy…', icon: 'duplicate', run: () => saveDocAs(doc, { copy: true }) },
    { label: 'Save as pictures…', icon: 'image', run: () => exportPictures(doc) },
    { label: 'Save as Word (.docx)…', icon: 'word', run: () => toWord(doc) },
    { label: 'Save text as .txt…', icon: 'type', run: () => exportText(doc) },
    { label: 'Show in folder', icon: 'folder', disabled: !doc.fileId, run: () => api.showInFolder(doc.fileId) },
    { label: 'Print…', icon: 'print', sub: 'Ctrl+P', run: () => printDoc(doc) },
    'sep',
    { head: 'Document' },
    { label: 'Recognize text (OCR)…', icon: 'scan', disabled: doc.readOnlyEdits, run: () => recognizeText(doc) },
    { label: 'Insert pages…', icon: 'plus', run: () => insertMenu(anchor, state.mode === 'edit' ? editor.current + 1 : doc.pages.length) },
    { label: 'Watermark…', icon: 'watermark', run: () => docAction('watermark') },
    { label: 'Header, footer & page numbers…', icon: 'hash', run: () => docAction('headerFooter') },
    { label: doc.security ? 'Change password…' : 'Protect with password…', icon: 'lock', run: () => docAction('protect') },
    { label: 'Properties…', icon: 'info', run: () => docAction('properties') },
    { label: 'Compress…', icon: 'compress', run: () => {
      tools.compress = null;
      go('tool', { tool: 'compress' });
      tools.loadCompress({ doc });
    } },
    { label: 'Split…', icon: 'split', run: () => {
      tools.split = null;
      go('tool', { tool: 'split' });
      tools.loadSplit({ doc });
    } },
    'sep',
    { label: 'Close document', icon: 'x', sub: 'Ctrl+W', run: () => closeDocument(doc) },
  ], { align: 'right' });
}

// ------------------------------------------------------------------ home header + selection bar
const search = $('#home-search');
search.addEventListener('input', debounce(() => home.setQuery(search.value), 150));
search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    search.value = '';
    home.setQuery('');
  }
});
for (const b of $$('#seg-size button')) {
  b.onclick = () => {
    home.setSize(b.dataset.size);
    syncSizeSeg();
  };
}
function syncSizeSeg() {
  for (const b of $$('#seg-size button')) b.setAttribute('aria-pressed', String(b.dataset.size === home.size));
}
syncSizeSeg();
$('#btn-open').onclick = () => openPicker();

function updateHomeSelbar() {
  const n = state.homeSel.length;
  $('#home-selbar').hidden = !n || !(state.route === 'home' || state.route === 'favorites');
  $('#hs-count').textContent = `${n} selected`;
  $('#hs-merge').hidden = n < 2;
}
$('#home-selbar').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const ids = state.homeSel;
  if (b.id === 'hs-open') openRecent(ids);
  else if (b.id === 'hs-fav') {
    const allFav = ids.every((id) => home.items.find((i) => i.id === id)?.fav);
    await api.setFav(ids, !allFav);
    await home.load();
  } else if (b.id === 'hs-merge') mergeRecent(ids);
  else if (b.id === 'hs-remove') {
    await api.removeRecent(ids);
    home.setSel([]);
    await home.load();
    toast(`Removed ${plural(ids.length, 'document')} from the list (files are not deleted)`);
  } else if (b.id === 'hs-clear') home.setSel([]);
});

async function mergeRecent(ids) {
  const results = [];
  for (const id of ids) {
    const r = await api.openRecent(id);
    if (r?.error) toast(`Couldn't open: ${r.error}`);
    else results.push(r);
  }
  tools.files.merge = [];
  home.setSel([]);
  go('tool', { tool: 'merge' });
  await tools.addMergeFiles(results);
}

function recentMenu(pt, ids) {
  const it = home.items.find((i) => i.id === ids[0]);
  showMenu(pt, [
    { label: ids.length > 1 ? `Open ${ids.length} documents` : 'Open', icon: 'open', run: () => openRecent(ids) },
    { label: ids.length > 1 ? 'Merge into one PDF…' : 'Merge with others…', icon: 'merge', run: () => mergeRecent(ids) },
    { label: it?.fav ? 'Remove from favorites' : 'Add to favorites', icon: 'star', run: async () => {
      await api.setFav(ids, !it?.fav);
      home.load();
    } },
    { label: 'Show in folder', icon: 'folder', disabled: ids.length !== 1 || !it?.exists, run: () => api.showInFolder(ids[0]) },
    'sep',
    { label: 'Remove from this list', icon: 'x', run: async () => {
      await api.removeRecent(ids);
      home.setSel([]);
      home.load();
    } },
  ]);
}

// ------------------------------------------------------------------ settings
const saveSettings = async (patch) => (session.settings = await api.setSettings(patch));

/** What the settings say about the activation key (see src/main/keys.js). */
function keyText(k) {
  if (k.status !== 'ok' && plus.on && plus.early) return 'You used BoniPDF before Plus existed. All features stay free for you on this PC.';
  if (k.status !== 'ok' && plus.on) return `Free version, as long as you like. BoniPDF Plus adds watermarks, page numbers, the smallest file sizes, and text recognition and Word files for more than ${plus.free.ocrPages} pages.`;
  if (k.status !== 'ok') return 'BoniPDF is free today, with all features. If you have a key from bonitool.com, enter it here.';
  return k.kind === 'free' ? 'Your key is valid. BoniPDF stays free for you for life.' : `Your key is valid. Paid version for: ${k.apps.join(', ')}.`;
}

/** Saves the key from the field; a wrong one leaves the stored one alone. */
async function saveKey(page, again) {
  const r = await api.setKey(page.querySelector('#key-text').value);
  if (r.status === 'ok') {
    await loadPlus();
    toast('Your key is valid. Thank you!');
    return again();
  }
  const note = page.querySelector('#key-error');
  note.hidden = false;
  note.textContent = r.status === 'other' ? `This key is for ${r.apps.join(', ')}, not for BoniPDF.` : r.status === 'none' ? 'Paste your key first.' : 'This key is not valid. Copy the whole key from the e-mail: it is one long line.';
}

async function renderSettings() {
  const s = session.settings;
  const [info, key] = await Promise.all([api.info(), api.getKey()]);
  views.page.innerHTML = `
    <div class="page-head"><h1>Settings</h1></div>
    <div class="cards2">
      <div class="info-card">
        <h2>${icon('settings', 18)}General</h2>
        <div class="pp-row"><label class="pp-l">Appearance</label><div class="seg seg-sm" id="set-theme">${[['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-v="${v}" aria-pressed="${(s.theme || 'system') === v}">${l}</button>`).join('')}</div></div>
        <label class="field">Your name (for comments and signatures)<input id="set-author" maxlength="80" value="${esc(s.author || '')}" placeholder="e.g. Alex Smith"></label>
        <div class="pp-row"><label class="pp-l">Open documents at</label><div class="seg seg-sm" id="set-zoom">${[['width', 'Page width'], ['page', 'Whole page'], ['100', '100%']].map(([v, l]) => `<button data-v="${v}" aria-pressed="${(s.defaultZoom || 'width') === v}">${l}</button>`).join('')}</div></div>
        <div class="switch-row"><span class="t"><b>Reopen my documents</b><span>When BoniPDF starts, open the documents that were open last time</span></span><button class="switch" id="set-restore" role="switch" aria-checked="${!!s.restoreSession}"></button></div>
      </div>
      <div class="info-card">
        <h2>${icon('clock', 18)}Recent documents</h2>
        <p>BoniPDF remembers the documents you open so you can find them again on the home page. Only the list is stored — never copies of your files.</p>
        <div><button class="btn-outline" id="set-clear-recent">${icon('trash', 16)}Clear the list</button></div>
      </div>
      <div class="info-card">
        <h2>${icon('lock', 18)}Privacy</h2>
        <p>BoniPDF works completely offline. Your documents never leave your PC — nothing is uploaded, and there are no accounts or tracking.</p>
        <div><button class="btn-outline" id="set-data">${icon('folder', 16)}Open settings folder</button></div>
      </div>
      <div class="info-card">
        <h2>${icon('check', 18)}Activation key</h2>
        <p id="key-state">${esc(keyText(key))}</p>
        <label class="field" style="flex:0 0 auto">Paste the whole key from the e-mail<input id="key-text" maxlength="1000" spellcheck="false" autocomplete="off" placeholder="BONIPDF-XXXX-XXXX-XXXX-XXXX"></label>
        <p class="small danger-text" id="key-error" role="alert" hidden></p>
        <div><button class="btn-outline" id="key-save">Save key</button>${plus.full ? '' : ' <button class="btn-outline" id="plus-site">See BoniPDF Plus</button>'}</div>
        <p class="small">The key is checked on this PC. BoniPDF does not go online for it.</p>
      </div>
      <div class="info-card">
        <h2>${icon('logo', 18)}About BoniPDF</h2>
        <p>Version ${esc(info.version)} · Electron ${esc(info.electron)}</p>
        <p class="small">Uses PDF.js (Apache 2.0) to show documents and pdf-lib (MIT) to write them.</p>
        <div><button class="btn-outline" id="set-intro">Show the introduction</button> <button class="btn-outline" id="set-site">${icon('open', 16)}Website</button></div>
      </div>
    </div>
    <div class="info-card">
      <h2>${icon('type', 18)}Keyboard shortcuts</h2>
      <div class="keys">${[
        ['Ctrl+O', 'Open'], ['Ctrl+S', 'Save'], ['Ctrl+Shift+S', 'Save as'], ['Ctrl+P', 'Print'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo'], ['Ctrl+F', 'Find'],
        ['Ctrl+W', 'Close document'], ['Ctrl+Tab', 'Next document'], ['Ctrl + / Ctrl −', 'Zoom'], ['Ctrl+0 / Ctrl+9', 'Fit width / page'],
        ['Delete', 'Delete selection'], ['Ctrl+C / Ctrl+V / Ctrl+D', 'Copy / paste / duplicate'], ['Arrows', 'Nudge (Shift: 10 pt)'], ['Esc', 'Back to Select'],
        ...TOOLS.filter((t) => t !== 'sep' && t.key).map((t) => [t.key.toUpperCase(), t.label]),
      ].map(([k, l]) => `<div><kbd>${esc(k)}</kbd><span>${esc(l)}</span></div>`).join('')}</div>
    </div>`;
  for (const b of $$('#set-theme button', views.page)) b.onclick = async () => {
    session.settings = await api.setSettings({ theme: b.dataset.v });
    applyTheme();
    renderSettings();
  };
  for (const b of $$('#set-zoom button', views.page)) b.onclick = async () => {
    session.settings = await api.setSettings({ defaultZoom: b.dataset.v });
    save('fit', b.dataset.v === '100' ? null : b.dataset.v);
    renderSettings();
  };
  $('#set-restore', views.page).onclick = async () => {
    session.settings = await api.setSettings({ restoreSession: !s.restoreSession });
    renderSettings();
  };
  $('#set-author', views.page).onchange = async (e) => {
    session.settings = await api.setSettings({ author: e.target.value.trim() });
    toast('Saved');
  };
  $('#set-clear-recent', views.page).onclick = async () => {
    if (!(await confirmBox({ title: 'Clear the recent list?', message: 'The documents themselves are not deleted.', ok: 'Clear', danger: true }))) return;
    await api.clearRecent();
    toast('The recent list is empty');
  };
  $('#key-save', views.page).onclick = () => saveKey(views.page, renderSettings);
  $('#set-data', views.page).onclick = () => api.openDataDir();
  $('#set-intro', views.page).onclick = () => introduce(session.settings, saveSettings, true);
  if ($('#plus-site', views.page)) $('#plus-site', views.page).onclick = () => api.openUrl(plus.url);
  $('#set-site', views.page).onclick = () => api.openUrl('https://bonitool.com');
}

function applyTheme() {
  const t = session.settings.theme || 'system';
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// ------------------------------------------------------------------ keyboard
function typing(e) {
  const t = e.target;
  return t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
}

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const k = e.key.toLowerCase();
  const doc = active();
  const inDoc = state.route === 'doc' && doc;
  const inEditor = inDoc && state.mode === 'edit';
  const inOrg = inDoc && state.mode === 'organize';

  // global
  if (mod && k === 'o') {
    e.preventDefault();
    return openPicker();
  }
  if (mod && e.key === 'Tab' && session.docs.length) {
    e.preventDefault();
    const i = session.docs.indexOf(doc);
    const n = session.docs.length;
    return showDoc(session.docs[((i < 0 ? -1 : i) + (e.shiftKey ? -1 : 1) + n) % n]);
  }
  if (mod && k === 'k' && !inDoc) {
    e.preventDefault();
    if (state.route !== 'home' && state.route !== 'favorites') go('home');
    return search.focus();
  }
  if (!inDoc) {
    if (mod && k === 'a' && !typing(e) && !views.home.hidden) {
      e.preventDefault();
      home.selectAll();
    }
    if (e.key === 'Escape' && state.homeSel.length) home.setSel([]);
    return;
  }

  // document
  if (mod && k === 's') {
    e.preventDefault();
    return doSave(doc, e.shiftKey);
  }
  if (mod && k === 'p') {
    e.preventDefault();
    return printDoc(doc);
  }
  if (mod && k === 'w') {
    e.preventDefault();
    return closeDocument(doc);
  }
  if (mod && k === 'f' && inEditor) {
    e.preventDefault();
    editor.toggleFind(true);
    return updateHeader();
  }
  if (typing(e)) {
    if (e.key === 'Escape' && editor.editing) {
      e.preventDefault();
      editor.stopEditing();
    } else if (e.key === 'Escape' && e.target.closest?.('.ff, .ed-props')) {
      e.target.blur(); // leave a form field / panel input, back to the page
      editor.stage.focus();
    }
    if (mod && (k === 'b' || k === 'i') && editor.editing) {
      e.preventDefault();
      const o = doc.findObject(editor.editing)?.obj;
      if (o) editor.applyStyle(k === 'b' ? { bold: !o.bold } : { italic: !o.italic });
    }
    return;
  }
  if (mod && k === 'z') {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (mod && k === 'y') {
    e.preventDefault();
    return redo();
  }
  if (mod && ['=', '+', '-', '0', '9'].includes(e.key) && inEditor) {
    e.preventDefault();
    if (e.key === '0') return editor.setFit('width');
    if (e.key === '9') return editor.setFit('page');
    return editor.setZoom(editor.zoom * (e.key === '-' ? 1 / 1.2 : 1.2));
  }
  if (inOrg) {
    if (mod && k === 'a') {
      e.preventDefault();
      return organizer.selectAll();
    }
    if (e.key === 'Delete' || e.key === 'Backspace') return organizer.act('del');
    if (mod && k === 'd') {
      e.preventDefault();
      return organizer.act('dup');
    }
    if (e.key === 'Escape') return organizer.setSel([]);
    return;
  }
  // editor
  const hasSel = editor.sel.length > 0;
  if ((e.key === 'Delete' || e.key === 'Backspace') && hasSel) {
    e.preventDefault();
    return editor.deleteSel();
  }
  if (mod && k === 'c' && hasSel) {
    if (window.getSelection()?.toString()) return; // copying document text
    e.preventDefault();
    return editor.copySel();
  }
  if (mod && k === 'x' && hasSel) {
    e.preventDefault();
    if (editor.copySel()) editor.deleteSel();
    return;
  }
  if (mod && k === 'd' && hasSel) {
    e.preventDefault();
    return editor.duplicateSel();
  }
  if (mod && k === 'a') {
    e.preventDefault();
    const p = editor.page;
    if (p) editor.select(p.objects.map((o) => o.id));
    return;
  }
  if (e.key.startsWith('Arrow') && hasSel) {
    e.preventDefault();
    const d = e.shiftKey ? 10 : 1;
    const [dx, dy] = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
    return editor.nudge(dx, dy);
  }
  if (e.key === 'Enter' && editor.sel.length === 1) {
    const o = doc.findObject(editor.sel[0])?.obj;
    if (o && (o.type === 'text' || o.type === 'note')) {
      e.preventDefault();
      return editor.startEditing(o.id, { selectAll: false });
    }
  }
  if (e.key === 'Escape') {
    if (editor.find.open) {
      editor.toggleFind(false);
      return updateHeader();
    }
    if (hasSel) return editor.select([]);
    return editor.setTool('select');
  }
  if (e.key === 'PageDown' || e.key === 'PageUp') {
    e.preventDefault();
    return editor.goTo(editor.current + (e.key === 'PageDown' ? 1 : -1));
  }
  if (e.key === 'Home' && mod) return editor.goTo(0);
  if (e.key === 'End' && mod) return editor.goTo(doc.pages.length - 1);
  if (e.key === ' ' && !editor.spaceDown) {
    e.preventDefault();
    editor.spaceDown = true;
    editor.stage.classList.add('panning');
    return;
  }
  if (!mod && !e.altKey && k.length === 1) {
    const t = TOOLS.find((x) => x !== 'sep' && x.key === k);
    if (!t) return;
    e.preventDefault();
    if (t.id === 'image') return editor.insertImage();
    if (t.id === 'signature') return addSignature();
    if (t.id === 'stamp') return editor.stampMenu($('[data-tool="stamp"]', views.editor));
    editor.setTool(t.id);
  }
});

document.addEventListener('keyup', (e) => {
  if (e.key === ' ' && editor.spaceDown) {
    editor.spaceDown = false;
    editor.stage.classList.remove('panning');
  }
});

document.addEventListener('paste', (e) => {
  if (state.route !== 'doc' || state.mode !== 'edit' || typing(e) || document.querySelector('dialog[open]')) return;
  editor.pasteFromClipboard(e);
});

// ------------------------------------------------------------------ drag & drop
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  $('#drop-hint-text').textContent = state.route === 'tool' && ['merge', 'images', 'split', 'compress'].includes(state.tool)
    ? 'Drop files to add them'
    : state.route === 'doc' ? 'Drop a PDF or picture to insert its pages here — or hold Ctrl to open it' : 'Drop PDFs or pictures to open them';
  $('#drop-hint').hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('#drop-hint').hidden = true;
});
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('#drop-hint').hidden = true;
  const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  const inTool = state.route === 'tool';
  const inDoc = state.route === 'doc' && active() && !e.ctrlKey;
  const results = await api.openPaths(paths, { remember: !inTool && !inDoc });
  if (inTool && (await tools.addDropped(results))) return;
  if (inDoc) return insertDropped(results, e);
  openFiles(results);
});

async function insertDropped(results, e) {
  const doc = active();
  let at = doc.pages.length;
  if (state.mode === 'edit') {
    // Pictures dropped on a page go onto that page.
    const imgs = results.filter((r) => r.kind === 'image' && !r.error);
    const frame = document.elementFromPoint(e.clientX, e.clientY)?.closest('.pg');
    if (imgs.length && imgs.length === results.length && frame) {
      for (const r of imgs) await editor.insertImage({ bytes: r.bytes, type: r.type || (/\.png$/i.test(r.name) ? 'png' : 'jpg') });
      return;
    }
    at = editor.current + 1;
  } else {
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('.otile');
    if (t) at = doc.pageIndex(t.dataset.id) + 1;
  }
  let added = 0;
  for (const r of results) {
    if (r.error) {
      toast(`${r.name}: ${r.error}`);
      continue;
    }
    try {
      const pages = r.kind === 'pdf' ? await pagesFromPdf(doc, r.bytes, r.name) : await pagesFromImages(doc, [r], { fit: 'a4', margin: 24 });
      const where = at;
      doc.change(`Insert ${r.name}`, () => doc.insertPages(pages, where));
      at += pages.length;
      added += pages.length;
    } catch (err) {
      if (!err.cancelled) toast(`Couldn't insert ${r.name}: ${friendly(err)}`);
    }
  }
  if (added) toast(`${plural(added, 'page')} inserted`, { action: { label: 'Undo', run: () => doc.undo() } });
}

// ------------------------------------------------------------------ session events
onSession(() => {
  // Remember which saved documents are open, for "Reopen my documents".
  save('openDocs', session.docs.filter((d) => d.fileId).map((d) => d.fileId));
  renderDocList();
  if (state.route === 'doc') updateHeader();
});

api.on('open:files', (results) => openFiles(results));

/** After the button in the e-mail: says what came of the key. */
async function linkedKey() {
  const r = await api.linkedKey();
  if (!r) return;
  await loadPlus();
  if (r.status !== 'ok') toast(r.status === 'other' ? `This key is for ${r.apps.join(', ')}, not for BoniPDF.` : 'The key in this link is not valid. Copy the whole key from the e-mail into Settings.', { ms: 8000 });
  else toast(r.kind === 'free' ? 'Your key is active. BoniPDF stays free for you for life.' : 'Your key is active. Thank you!', { ms: 6000 });
  if (state.route === 'settings') renderSettings();
}
api.on('key:linked', linkedKey);

// ------------------------------------------------------------------ start
(async () => {
  session.settings = await api.getSettings();
  await loadPlus();
  applyTheme();
  initProps(session.settings);
  const dz = session.settings.defaultZoom;
  if (dz && store('fit', undefined) === undefined) save('fit', dz === '100' ? null : dz);
  $('#brand-mark').innerHTML = icon('logo', 20);
  go('home');
  initFonts().catch(() => {});
  const last = store('openDocs', []);
  const pending = await api.pending();
  // Not in the way of somebody who opened a document from Explorer.
  if (!pending?.length) await introduce(session.settings, saveSettings).catch((e) => api.log(`introduction: ${e.message}`));
  await offerRecovery((d) => showDoc(d, 'edit'));
  startAutosave();
  if (session.settings.restoreSession && last.length) {
    const known = new Set((await api.recent()).filter((r) => r.exists).map((r) => r.id));
    const ids = last.filter((id) => known.has(id));
    if (ids.length) await openRecent(ids);
  }
  if (pending?.length) await openFiles(pending);
  document.body.classList.add('ready');
  await linkedKey();
})();

// Expose a tiny hook for automated UI tests.
window.__pdfbot = { session, state, editor, organizer, home, tools, go, showDoc, openFiles, setMode, autosave };

