// Tool pages: Merge, Split, Pictures to PDF, Compress, Protect / Unlock.
import { icon } from './icons.js';
import { $, $$, esc, api, toast, busy, plus, plusBox, formatBytes, plural, baseName } from './util.js';
import { DocModel, parseRanges, chunk } from './model.js';
import { loadPdf, renderPage } from './engine.js';
import { askPassword, docFromPdf, pagesFromImages, buildBytes, addDoc, rasterizeDoc, friendly, session } from './docs.js';
import { enableDragReorder } from './editor.js';
import { protectDialog } from './dialogs.js';

const HEADS = {
  merge: ['merge', 'Merge PDFs', 'Combine PDFs and pictures into one document. Drag to change the order, and choose which pages of each file to use.'],
  split: ['split', 'Split PDF', 'Turn one PDF into several smaller files.'],
  images: ['images', 'Pictures to PDF', 'Make a PDF from photos or scans, one page per picture.'],
  compress: ['compress', 'Compress PDF', 'Make a PDF smaller to send by email or upload.'],
  protect: ['lock', 'Protect & unlock', 'Add a password to a PDF, or remove one you know.'],
};

export class Tools {
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks; // { openDoc(doc, mode) }
    this.files = { merge: [], images: [] };
    this.split = null;
    this.compress = null;
  }

  head(id) {
    const [ic, title, sub] = HEADS[id];
    return `<div class="page-head tool-head"><span class="th-ic">${icon(ic, 24)}</span><div><h1>${esc(title)}</h1><p class="muted">${esc(sub)}</p></div></div>`;
  }

  show(id) {
    this.current = id;
    if (id === 'merge') this.renderMerge();
    else if (id === 'split') this.renderSplit();
    else if (id === 'images') this.renderImages();
    else if (id === 'compress') this.renderCompress();
    else if (id === 'protect') this.renderProtect();
  }

  /** Files dropped on the window while a tool page is open. */
  async addDropped(results) {
    if (this.current === 'merge') return this.addMergeFiles(results);
    if (this.current === 'images') return this.addImages(results.filter((r) => r.kind === 'image'));
    const pdf = results.find((r) => r.kind === 'pdf');
    if (pdf && this.current === 'split') return this.loadSplit(pdf);
    if (pdf && this.current === 'compress') return this.loadCompress(pdf);
    return false;
  }

  // ------------------------------------------------------------ helpers
  async readPdfFile(r) {
    const { pdf, password } = await loadPdf(r.bytes, { askPassword: (w) => askPassword(r.name, w) });
    return { ...r, pdf, password, count: pdf.numPages };
  }

  async thumbOf(f) {
    try {
      const c = document.createElement('canvas');
      const pg = await f.pdf.getPage(1);
      const vp = pg.getViewport({ scale: 1 });
      await renderPage({ pdf: f.pdf }, 0, c, 56 / Math.max(vp.width, vp.height), { dpr: 2, priority: 1 });
      return c.toDataURL('image/jpeg', 0.8);
    } catch {
      return null;
    }
  }

  fileList(kind, files, { ranges = false } = {}) {
    if (!files.length) return '';
    return `<div class="folder-list file-list" id="${kind}-list">${files.map((f, i) => `
      <div class="frow" data-id="${i}" draggable="true">
        <span class="drag" title="Drag to reorder">⋮⋮</span>
        <span class="fi tthumb">${f.thumb ? `<img src="${f.thumb}" alt="">` : icon(f.kind === 'image' ? 'image' : 'file', 20)}</span>
        <span class="fb"><b>${esc(f.name)}</b><span class="muted small">${f.kind === 'image' ? `${f.w || ''}${f.w ? ' × ' : ''}${f.h || ''} picture` : plural(f.count, 'page')} · ${formatBytes(f.bytes.length)}</span></span>
        ${ranges && f.kind === 'pdf' ? `<label class="field inline">Pages<input data-range="${i}" value="${esc(f.range || 'all')}" placeholder="all"></label>` : ''}
        <button class="btn-ghost btn-sm icon-btn" data-up="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>${icon('up', 16)}</button>
        <button class="btn-ghost btn-sm icon-btn" data-down="${i}" title="Move down" ${i === files.length - 1 ? 'disabled' : ''}>${icon('down', 16)}</button>
        <button class="btn-ghost btn-sm icon-btn" data-rm="${i}" title="Remove">${icon('x', 16)}</button>
      </div>`).join('')}</div>`;
  }

  wireList(kind, files, rerender) {
    const list = $(`#${kind}-list`, this.root);
    if (!list) return;
    list.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const i = +(b.dataset.up ?? b.dataset.down ?? b.dataset.rm);
      if (b.dataset.rm !== undefined) files.splice(i, 1);
      else if (b.dataset.up !== undefined && i > 0) [files[i - 1], files[i]] = [files[i], files[i - 1]];
      else if (b.dataset.down !== undefined && i < files.length - 1) [files[i + 1], files[i]] = [files[i], files[i + 1]];
      rerender();
    };
    for (const inp of $$('[data-range]', list)) inp.oninput = () => (files[+inp.dataset.range].range = inp.value);
    enableDragReorder(list, '.frow', (ids, to) => {
      const moving = ids.map((x) => files[+x]);
      const rest = files.filter((f) => !moving.includes(f));
      const before = files.slice(0, to).filter((f) => !moving.includes(f)).length;
      rest.splice(before, 0, ...moving);
      files.splice(0, files.length, ...rest);
      rerender();
    });
  }

  // ------------------------------------------------------------ merge
  renderMerge() {
    const files = this.files.merge;
    const pages = files.reduce((n, f) => n + (f.kind === 'image' ? 1 : (parseRanges(f.range || 'all', f.count) || []).length), 0);
    this.root.innerHTML = `${this.head('merge')}
      ${this.fileList('merge', files, { ranges: true })}
      <button class="dropzone big-drop" id="merge-add">${icon('plus', 20)}<span>${files.length ? 'Add more files' : 'Choose PDFs or pictures'} <span class="muted">— or drop them here</span></span></button>
      ${files.length ? `<div class="tool-foot">
        <label class="check"><input type="checkbox" id="merge-bm" checked> Add a bookmark for each file</label>
        <span class="grow"></span><span class="muted">${plural(pages, 'page')} in total</span>
        <button class="btn-outline" id="merge-clear">Clear</button>
        <button class="btn-primary" id="merge-go" ${files.length < 1 ? 'disabled' : ''}>${icon('merge', 16)}Merge ${plural(files.length, 'file')}</button></div>` : ''}`;
    $('#merge-add', this.root).onclick = async () => this.addMergeFiles(await api.pick({ kinds: 'both', multi: true, remember: false, title: 'Choose files to merge' }));
    $('#merge-clear', this.root)?.addEventListener('click', () => {
      files.length = 0;
      this.renderMerge();
    });
    $('#merge-go', this.root)?.addEventListener('click', () => this.doMerge());
    this.wireList('merge', files, () => this.renderMerge());
  }

  async addMergeFiles(results) {
    for (const r of results || []) {
      if (r.error) {
        toast(`${r.name}: ${r.error}`);
        continue;
      }
      try {
        if (r.kind === 'pdf') {
          const f = await this.readPdfFile(r);
          f.thumb = await this.thumbOf(f);
          f.range = 'all';
          this.files.merge.push(f);
        } else {
          const url = URL.createObjectURL(new Blob([r.bytes]));
          this.files.merge.push({ ...r, thumb: url, count: 1 });
        }
      } catch (e) {
        if (!e.cancelled) toast(`Couldn't read ${r.name}: ${friendly(e)}`);
      }
    }
    this.renderMerge();
    return true;
  }

  async doMerge() {
    const files = this.files.merge;
    for (const f of files) {
      if (f.kind === 'pdf' && !parseRanges(f.range || 'all', f.count)) return toast(`${f.name}: use “all” or page numbers like 1-3, 5`);
    }
    const bookmarks = $('#merge-bm', this.root)?.checked;
    const doc = await busy('Merging…', async () => {
      const d = new DocModel({ name: files.length > 1 ? 'Merged.pdf' : files[0].name });
      const marks = [];
      for (const f of files) {
        let pages;
        if (f.kind === 'pdf') {
          const src = d.addSource(f.bytes, { password: f.password, name: f.name });
          d.sources.get(src).pdf = f.pdf;
          const idx = parseRanges(f.range || 'all', f.count);
          pages = [];
          for (const i of idx) {
            const pg = await f.pdf.getPage(i + 1);
            const vp = pg.getViewport({ scale: 1, rotation: 0 });
            pages.push(DocModel.sourcePage(src, i, { w: vp.width, h: vp.height, view: pg.view.slice(), baseRot: pg.rotate }));
          }
        } else {
          pages = await pagesFromImages(d, [f], { fit: 'a4', margin: 24 });
        }
        if (pages.length) marks.push({ title: baseName(f.name), pageId: pages[0].id, children: [] });
        d.pages.push(...pages);
      }
      // The first PDF is the base; its own outline would point only at its pages.
      d.bookmarks = bookmarks ? marks : [];
      d.originalOutline = [];
      d.markUnsaved();
      return d;
    });
    addDoc(doc);
    this.files.merge = [];
    this.hooks.openDoc(doc, 'organize');
    toast(`Merged ${plural(files.length, 'file')} — check the order, then save`);
  }

  // ------------------------------------------------------------ split
  renderSplit() {
    const s = this.split;
    if (!s) {
      this.root.innerHTML = `${this.head('split')}${this.pickFromOpen('split')}
        <button class="dropzone big-drop" id="split-pick">${icon('file', 20)}<span>Choose a PDF <span class="muted">— or drop it here</span></span></button>`;
      $('#split-pick', this.root).onclick = async () => {
        const [r] = await api.pick({ kinds: 'pdf', title: 'Choose a PDF to split' });
        if (r) this.loadSplit(r);
      };
      this.wireOpenPick('split', (doc) => this.loadSplit({ doc }));
      return;
    }
    const groups = this.splitGroups();
    this.root.innerHTML = `${this.head('split')}
      <div class="folder-list"><div class="frow"><span class="fi tthumb">${s.thumb ? `<img src="${s.thumb}" alt="">` : icon('file', 20)}</span><span class="fb"><b>${esc(s.name)}</b><span class="muted small">${plural(s.count, 'page')}</span></span><button class="btn-ghost btn-sm" id="split-other">Choose another</button></div></div>
      <div class="info-card split-opts">
        <label class="radio"><input type="radio" name="sm" value="every" ${s.mode === 'every' ? 'checked' : ''}> Every <input type="number" id="split-n" min="1" max="${s.count}" value="${s.every}" class="mini"> pages</label>
        <label class="radio"><input type="radio" name="sm" value="each" ${s.mode === 'each' ? 'checked' : ''}> Each page as its own file</label>
        <label class="radio"><input type="radio" name="sm" value="ranges" ${s.mode === 'ranges' ? 'checked' : ''}> By ranges — one file per range: <input id="split-ranges" value="${esc(s.ranges)}" placeholder="1-3, 4-10, 11-"></label>
        <label class="radio"><input type="radio" name="sm" value="extract" ${s.mode === 'extract' ? 'checked' : ''}> Extract pages into one file: <input id="split-extract" value="${esc(s.extract)}" placeholder="1, 3, 5-7"></label>
      </div>
      <div class="tool-foot"><span class="muted">${groups ? `Creates ${plural(groups.length, 'file')}: ${esc(groups.slice(0, 4).map((g) => `pages ${rangeText(g)}`).join(' · '))}${groups.length > 4 ? ' …' : ''}` : 'Check the page numbers'}</span><span class="grow"></span>
        <button class="btn-primary" id="split-go" ${groups ? '' : 'disabled'}>${icon('split', 16)}Split and save…</button></div>`;
    $('#split-other', this.root).onclick = () => {
      this.split = null;
      this.renderSplit();
    };
    for (const r of $$('input[name=sm]', this.root)) r.onchange = () => {
      s.mode = r.value;
      this.renderSplit();
    };
    const keep = (id, key, isNum = false) => {
      const el = $(id, this.root);
      el.oninput = () => {
        s[key] = isNum ? Math.max(1, +el.value || 1) : el.value;
        const g = this.splitGroups();
        $('#split-go', this.root).disabled = !g;
        $('.tool-foot .muted', this.root).textContent = g ? `Creates ${plural(g.length, 'file')}: ${g.slice(0, 4).map((x) => `pages ${rangeText(x)}`).join(' · ')}${g.length > 4 ? ' …' : ''}` : 'Check the page numbers';
      };
      el.onfocus = () => {
        const radio = el.closest('label').querySelector('input[type=radio]');
        if (!radio.checked) {
          radio.checked = true;
          s.mode = radio.value;
        }
      };
    };
    keep('#split-n', 'every', true);
    keep('#split-ranges', 'ranges');
    keep('#split-extract', 'extract');
    $('#split-go', this.root).onclick = () => this.doSplit();
  }

  splitGroups() {
    const s = this.split;
    if (s.mode === 'every') return chunk(s.count, Math.max(1, s.every));
    if (s.mode === 'each') return chunk(s.count, 1);
    if (s.mode === 'extract') {
      const r = parseRanges(s.extract, s.count);
      return r ? [r] : null;
    }
    const parts = String(s.ranges).split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return null;
    const out = [];
    for (const p of parts) {
      const r = parseRanges(p, s.count);
      if (!r) return null;
      out.push(r);
    }
    return out;
  }

  async loadSplit(r) {
    try {
      let doc = r.doc;
      if (!doc) doc = await docFromPdf(r.bytes, { name: r.name, fileId: r.id });
      const s = { doc, name: doc.name, count: doc.pages.length, mode: 'every', every: Math.max(1, Math.ceil(doc.pages.length / 2)), ranges: '', extract: '' };
      const src = doc.sources.get(doc.baseSrc);
      if (src) s.thumb = await this.thumbOf({ pdf: src.pdf });
      this.split = s;
      this.renderSplit();
    } catch (e) {
      if (!e.cancelled) toast(`Couldn't open ${r.name}: ${friendly(e)}`);
    }
    return true;
  }

  async doSplit() {
    const s = this.split;
    const groups = this.splitGroups();
    if (!groups) return;
    const pad = String(s.count).length;
    const files = await busy('Splitting…', async (progress) => {
      const out = [];
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        const bytes = await buildBytes(s.doc, { pageIds: g.map((k) => s.doc.pages[k].id) });
        const label = g.length === 1 ? `page ${String(g[0] + 1).padStart(pad, '0')}` : `pages ${String(g[0] + 1).padStart(pad, '0')}-${String(g[g.length - 1] + 1).padStart(pad, '0')}`;
        out.push({ name: `${baseName(s.name)} - ${label}.pdf`, bytes });
        progress(i + 1, groups.length);
      }
      return out;
    });
    const r = await api.saveMany(files, 'Save the new PDFs to folder');
    if (r) toast(`Saved ${plural(r.count, 'file')}`, { action: { label: 'Show folder', run: () => api.showDir(r.dir) } });
  }

  // ------------------------------------------------------------ pictures to PDF
  renderImages() {
    const files = this.files.images;
    this.opts ||= { fit: 'a4', orientation: 'auto', margin: 24 };
    const o = this.opts;
    this.root.innerHTML = `${this.head('images')}
      ${this.fileList('images', files)}
      <button class="dropzone big-drop" id="img-add">${icon('plus', 20)}<span>${files.length ? 'Add more pictures' : 'Choose JPG or PNG pictures'} <span class="muted">— or drop them here</span></span></button>
      ${files.length ? `<div class="info-card">
        <div class="pp-row"><label class="pp-l">Page size</label><div class="seg seg-sm" id="img-fit">${[['image', 'Same as picture'], ['a4', 'A4'], ['letter', 'Letter']].map(([v, l]) => `<button data-v="${v}" aria-pressed="${o.fit === v}">${l}</button>`).join('')}</div></div>
        ${o.fit !== 'image' ? `<div class="pp-row"><label class="pp-l">Orientation</label><div class="seg seg-sm" id="img-or">${[['auto', 'Automatic'], ['portrait', 'Portrait'], ['landscape', 'Landscape']].map(([v, l]) => `<button data-v="${v}" aria-pressed="${o.orientation === v}">${l}</button>`).join('')}</div></div>` : ''}
        <div class="pp-row"><label class="pp-l">Margin</label><div class="seg seg-sm" id="img-margin">${[[0, 'None'], [24, 'Small'], [56, 'Large']].map(([v, l]) => `<button data-v="${v}" aria-pressed="${o.margin === v}">${l}</button>`).join('')}</div></div>
      </div>
      <div class="tool-foot"><span class="grow"></span><button class="btn-outline" id="img-clear">Clear</button><button class="btn-primary" id="img-go">${icon('images', 16)}Create PDF</button></div>` : ''}`;
    $('#img-add', this.root).onclick = async () => this.addImages(await api.pick({ kinds: 'image', multi: true, remember: false, title: 'Choose pictures' }));
    for (const [id, key, num] of [['#img-fit', 'fit'], ['#img-or', 'orientation'], ['#img-margin', 'margin', true]]) {
      for (const b of $$(`${id} button`, this.root)) b.onclick = () => {
        o[key] = num ? +b.dataset.v : b.dataset.v;
        this.renderImages();
      };
    }
    $('#img-clear', this.root)?.addEventListener('click', () => {
      files.length = 0;
      this.renderImages();
    });
    $('#img-go', this.root)?.addEventListener('click', () => this.doImages());
    this.wireList('images', files, () => this.renderImages());
  }

  async addImages(results) {
    for (const r of results || []) {
      if (r.error) {
        toast(`${r.name}: ${r.error}`);
        continue;
      }
      if (r.kind !== 'image') continue;
      const url = URL.createObjectURL(new Blob([r.bytes]));
      let w = 0;
      let hh = 0;
      try {
        const bmp = await createImageBitmap(new Blob([r.bytes]));
        w = bmp.width;
        hh = bmp.height;
        bmp.close();
      } catch {
        toast(`${r.name}: this picture can't be read`);
        continue;
      }
      this.files.images.push({ ...r, thumb: url, w, h: hh });
    }
    this.renderImages();
    return true;
  }

  async doImages() {
    const files = this.files.images;
    const o = this.opts;
    const doc = await busy('Creating PDF…', async () => {
      const d = new DocModel({ name: files.length === 1 ? `${baseName(files[0].name)}.pdf` : 'Pictures.pdf' });
      d.pages = await pagesFromImages(d, files, { fit: o.fit, orientation: o.orientation, margin: o.margin });
      d.markUnsaved();
      return d;
    });
    addDoc(doc);
    this.files.images = [];
    this.hooks.openDoc(doc, 'organize');
    toast(`Created a PDF with ${plural(files.length, 'page')} — save it when you're ready`);
  }

  // ------------------------------------------------------------ compress
  renderCompress() {
    const c = this.compress;
    if (!c) {
      this.root.innerHTML = `${this.head('compress')}${this.pickFromOpen('compress')}
        <button class="dropzone big-drop" id="cmp-pick">${icon('file', 20)}<span>Choose a PDF <span class="muted">— or drop it here</span></span></button>`;
      $('#cmp-pick', this.root).onclick = async () => {
        const [r] = await api.pick({ kinds: 'pdf', title: 'Choose a PDF to compress' });
        if (r) this.loadCompress(r);
      };
      this.wireOpenPick('compress', (doc) => this.loadCompress({ doc }));
      return;
    }
    const levels = [
      ['clean', 'Clean up', 'Removes unused data and packs the file. No loss in quality; text stays selectable.'],
      ['medium', 'Smaller', 'Pages become pictures at 150 dpi — good for reading on screen. Text can no longer be selected.'],
      ['strong', 'Smallest', 'Pages become pictures at 96 dpi. Best for email; fine print may get blurry.'],
    ];
    this.root.innerHTML = `${this.head('compress')}
      <div class="folder-list"><div class="frow"><span class="fi tthumb">${c.thumb ? `<img src="${c.thumb}" alt="">` : icon('file', 20)}</span><span class="fb"><b>${esc(c.name)}</b><span class="muted small">${plural(c.doc.pages.length, 'page')} · ${formatBytes(c.size)}</span></span><button class="btn-ghost btn-sm" id="cmp-other">Choose another</button></div></div>
      <div class="levels">${levels.map(([v, t, d]) => `<button class="level${c.level === v ? ' on' : ''}" data-v="${v}"><b>${t}</b><span>${d}</span>${c.results[v] ? `<em class="${c.results[v].length < c.size ? '' : 'none'}">${formatBytes(c.results[v].length)} · ${pct(c.size, c.results[v].length)}</em>` : ''}</button>`).join('')}</div>
      <div class="tool-foot"><span class="grow"></span>
        <button class="btn-outline" id="cmp-try">${icon('compress', 16)}${c.results[c.level] ? 'Compressed' : 'Compress'}</button>
        <button class="btn-primary" id="cmp-save" ${c.results[c.level] ? '' : 'disabled'}>${icon('save', 16)}Save as…</button></div>`;
    $('#cmp-other', this.root).onclick = () => {
      this.compress = null;
      this.renderCompress();
    };
    for (const b of $$('.level', this.root)) b.onclick = () => {
      c.level = b.dataset.v;
      this.renderCompress();
    };
    $('#cmp-try', this.root).onclick = () => this.runCompress();
    $('#cmp-save', this.root).onclick = async () => {
      const r = await api.saveAs(c.results[c.level], `${baseName(c.name)} (compressed).pdf`);
      if (r) toast(`Saved ${r.name} (${formatBytes(r.size)})`);
    };
  }

  async loadCompress(r) {
    try {
      const doc = r.doc || (await docFromPdf(r.bytes, { name: r.name, fileId: r.id }));
      const src = doc.sources.get(doc.baseSrc);
      const size = r.bytes ? r.bytes.length : src ? src.bytes.length : 0;
      this.compress = { doc, name: doc.name, size, level: 'clean', results: {}, thumb: src ? await this.thumbOf({ pdf: src.pdf }) : null };
      this.renderCompress();
    } catch (e) {
      if (!e.cancelled) toast(`Couldn't open ${r.name}: ${friendly(e)}`);
    }
    return true;
  }

  async runCompress() {
    const c = this.compress;
    if (c.results[c.level]) return;
    if (c.level !== 'clean' && !plus.full) return void plusBox({ title: 'Much smaller files', message: '“Smaller” and “Smallest” are part of BoniPDF Plus. “Clean up” stays free.' });
    const bytes = await busy('Compressing…', (progress) => (c.level === 'clean'
      ? buildBytes(c.doc)
      : rasterizeDoc(c.doc, c.level === 'medium' ? { dpi: 150, quality: 0.72 } : { dpi: 96, quality: 0.6 }, progress)));
    c.results[c.level] = bytes;
    this.renderCompress();
    if (bytes.length >= c.size) toast('This file is already well packed — try a stronger level');
  }

  // ------------------------------------------------------------ protect
  renderProtect() {
    this.root.innerHTML = `${this.head('protect')}
      <div class="cards2">
        <div class="info-card"><h2>${icon('lock', 18)}Add a password</h2><p>Encrypts the PDF. Choose who may open it and what they may do (print, copy, change).</p><div><button class="btn-primary" id="pr-add">${icon('file', 16)}Choose a PDF…</button></div></div>
        <div class="info-card"><h2>${icon('unlock', 18)}Remove a password</h2><p>If you know the password, save a copy that opens without one.</p><div><button class="btn-outline" id="pr-rm">${icon('file', 16)}Choose a PDF…</button></div></div>
      </div>`;
    $('#pr-add', this.root).onclick = async () => {
      const [r] = await api.pick({ kinds: 'pdf', title: 'Choose a PDF to protect' });
      if (!r || r.error) return r?.error && toast(r.error);
      try {
        const doc = await docFromPdf(r.bytes, { name: r.name, fileId: r.id });
        const sec = await protectDialog(doc);
        if (!sec || sec === 'remove') return;
        doc.security = sec;
        const bytes = await busy('Encrypting…', () => buildBytes(doc));
        const s = await api.saveAs(bytes, `${baseName(r.name)} (protected).pdf`);
        if (s) toast(`Saved ${s.name} — keep the password somewhere safe`);
      } catch (e) {
        if (!e.cancelled) toast(`Couldn't protect: ${friendly(e)}`);
      }
    };
    $('#pr-rm', this.root).onclick = async () => {
      const [r] = await api.pick({ kinds: 'pdf', title: 'Choose a protected PDF' });
      if (!r || r.error) return r?.error && toast(r.error);
      try {
        const doc = await docFromPdf(r.bytes, { name: r.name, fileId: r.id });
        if (!doc.wasProtected) return toast('This PDF has no password to open it');
        const bytes = await busy('Decrypting…', () => buildBytes(doc, { security: false }));
        const s = await api.saveAs(bytes, `${baseName(r.name)} (unlocked).pdf`);
        if (s) toast(`Saved ${s.name} without a password`);
      } catch (e) {
        if (!e.cancelled) toast(`Couldn't unlock: ${friendly(e)}`);
      }
    };
  }

  // ------------------------------------------------------------ open-document picker
  pickFromOpen(kind) {
    if (!session.docs.length) return '';
    return `<div class="from-open"><span class="facet-title">Use an open document</span><div class="chips">${session.docs.map((d, i) => `<button class="chip" data-open="${i}">${icon('file', 14)}<span>${esc(d.name)}</span></button>`).join('')}</div></div>`;
  }

  wireOpenPick(kind, fn) {
    for (const b of $$('[data-open]', this.root)) b.onclick = () => fn(session.docs[+b.dataset.open]);
  }
}

function rangeText(g) {
  return g.length === 1 ? `${g[0] + 1}` : `${g[0] + 1}–${g[g.length - 1] + 1}`;
}

function pct(a, b) {
  if (!a) return '';
  const p = Math.round((1 - b / a) * 100);
  return p > 0 ? `${p}% smaller` : 'not smaller';
}

