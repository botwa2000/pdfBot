// Home: recent documents as a gallery (BoniGallery's library layout), with quick tools.
import { icon } from './icons.js';
import { $, $$, h, esc, api, store, save, when, formatBytes, plural } from './util.js';

export const QUICK_TOOLS = [
  { id: 'open', label: 'Open & edit', sub: 'Text, drawing, signing', icon: 'open' },
  { id: 'merge', label: 'Merge PDFs', sub: 'Combine files into one', icon: 'merge' },
  { id: 'split', label: 'Split PDF', sub: 'Into several files', icon: 'split' },
  { id: 'images', label: 'Pictures to PDF', sub: 'JPG and PNG to PDF', icon: 'images' },
  { id: 'compress', label: 'Compress', sub: 'Make files smaller', icon: 'compress' },
  { id: 'protect', label: 'Protect', sub: 'Add or remove passwords', icon: 'lock' },
];

function groupOf(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return 'Earlier';
  const today = new Date(new Date().toDateString());
  const days = Math.round((today - new Date(d.toDateString())) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This week';
  if (days < 31) return 'This month';
  return 'Earlier';
}

export class Home {
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks; // { open(ids), tool(id), merge(ids), selectionChanged() }
    this.items = [];
    this.base = 'recent'; // or 'favorites'
    this.size = store('homeSize', 'medium');
    this.q = '';
    this.sel = new Set();
    this.root.innerHTML = `<div class="scroller" id="home-scroll" tabindex="-1">
      <div class="lib-head"><h1 id="home-title">Recent documents</h1><span class="muted" id="home-sub"></span></div>
      <div class="qtools" id="qtools"></div>
      <div id="home-list"></div>
      <div class="empty" id="home-empty" hidden></div>
    </div>`;
    this.list = $('#home-list', root);
    $('#qtools', root).innerHTML = QUICK_TOOLS.map((t) => `<button class="qtool" data-tool="${t.id}"><span class="qi">${icon(t.icon, 22)}</span><span class="qt"><b>${esc(t.label)}</b><span>${esc(t.sub)}</span></span></button>`).join('');
    $('#qtools', root).onclick = (e) => {
      const b = e.target.closest('[data-tool]');
      if (b) this.hooks.tool(b.dataset.tool);
    };
    this.list.addEventListener('click', (e) => this.onClick(e));
    this.list.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.closest('[data-id]')) this.hooks.open([+e.target.closest('[data-id]').dataset.id]);
    });
    this.list.addEventListener('contextmenu', (e) => {
      const t = e.target.closest('[data-id]');
      if (!t) return;
      e.preventDefault();
      const id = +t.dataset.id;
      if (!this.sel.has(id)) this.setSel([id]);
      this.hooks.contextMenu({ x: e.clientX, y: e.clientY }, [...this.sel]);
    });
  }

  async load() {
    this.items = await api.recent();
    this.render();
  }

  setBase(base) {
    this.base = base;
    this.setSel([]);
    this.render();
  }

  setSize(s) {
    this.size = s;
    save('homeSize', s);
    this.render();
  }

  setQuery(q) {
    this.q = q.trim().toLowerCase();
    this.render();
  }

  visibleItems() {
    let list = this.items;
    if (this.base === 'favorites') list = list.filter((i) => i.fav);
    if (this.q) list = list.filter((i) => `${i.name} ${i.folder}`.toLowerCase().includes(this.q));
    return list;
  }

  render() {
    const items = this.visibleItems();
    const fav = this.base === 'favorites';
    $('#home-title', this.root).textContent = this.q ? 'Search results' : fav ? 'Favorites' : 'Recent documents';
    $('#home-sub', this.root).textContent = items.length ? plural(items.length, 'document') : '';
    $('#qtools', this.root).hidden = fav || !!this.q;
    const empty = $('#home-empty', this.root);
    if (!items.length) {
      this.list.innerHTML = '';
      empty.hidden = false;
      empty.innerHTML = this.q
        ? `<div class="big">${icon('search', 34)}</div><h2>No documents match “${esc(this.q)}”</h2><p>Only documents you opened before are listed here.</p>`
        : fav
          ? `<div class="big">${icon('star', 34)}</div><h2>No favorites yet</h2><p>Star a document in Recent to keep it here.</p>`
          : `<div class="big">${icon('logo', 34)}</div><h2>Open a PDF to get started</h2><p>Edit text, highlight, draw, sign, fill in forms, and add, delete, rotate or merge pages. Everything stays on your PC.</p><button class="btn-primary" id="empty-open">${icon('open', 16)}Open a PDF</button><p class="muted small">or drop files on this window</p>`;
      $('#empty-open', empty)?.addEventListener('click', () => this.hooks.tool('open'));
      return;
    }
    empty.hidden = true;
    const listMode = this.size === 'list';
    let html = '';
    if (listMode) {
      html = `<div class="lhead"><span></span><span>Name</span><span>Folder</span><span>Pages</span><span>Size</span><span>Opened</span></div>${items.map((it) => this.row(it)).join('')}`;
    } else if (fav || this.q) {
      html = `<div class="dgrid dgrid-${this.size}">${items.map((it) => this.tile(it)).join('')}</div>`;
    } else {
      const groups = new Map();
      for (const it of items) {
        const g = groupOf(it.opened);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(it);
      }
      for (const [g, list] of groups) html += `<div class="ghead"><h2>${esc(g)}</h2><span class="meta">${plural(list.length, 'document')}</span></div><div class="dgrid dgrid-${this.size}">${list.map((it) => this.tile(it)).join('')}</div>`;
    }
    this.list.innerHTML = html;
    this.list.classList.toggle('selecting', this.sel.size > 0);
  }

  tile(it) {
    const sel = this.sel.has(it.id);
    return `<div class="dtile${sel ? ' sel' : ''}${it.exists ? '' : ' missing'}" data-id="${it.id}" tabindex="0" role="button" aria-label="${esc(it.name)}">
      <div class="dt-img">${it.thumb ? `<img src="pdfb://thumb/${it.id}?v=${Math.round(it.mtime || 0)}" alt="" draggable="false">` : `<span class="ph">${icon('file', 34)}</span>`}
        <button class="chk" data-act="sel" aria-label="Select">${icon('check', 14)}</button>
        <button class="star${it.fav ? ' on' : ''}" data-act="fav" aria-label="${it.fav ? 'Remove from favorites' : 'Add to favorites'}">${icon('star', 16)}</button>
        ${it.exists ? '' : '<span class="badge-miss">File not found</span>'}
      </div>
      <div class="dt-meta"><b title="${esc(it.name)}">${esc(it.name.replace(/\.pdf$/i, ''))}</b><span>${[it.pages ? plural(it.pages, 'page') : '', formatBytes(it.size), when(it.opened)].filter(Boolean).join(' · ')}</span></div>
    </div>`;
  }

  row(it) {
    const sel = this.sel.has(it.id);
    return `<div class="lrow${sel ? ' sel' : ''}${it.exists ? '' : ' missing'}" data-id="${it.id}" tabindex="0" role="button">
      <span class="lt">${it.thumb ? `<img src="pdfb://thumb/${it.id}?v=${Math.round(it.mtime || 0)}" alt="" draggable="false">` : icon('file', 20)}</span>
      <span class="c name">${it.fav ? `<i class="star-mini">${icon('star', 13)}</i>` : ''}${esc(it.name)}</span>
      <span class="c" title="${esc(it.folder)}">${esc(it.folder)}</span>
      <span class="c">${it.pages || ''}</span>
      <span class="c">${formatBytes(it.size)}</span>
      <span class="c">${it.exists ? esc(when(it.opened)) : 'File not found'}</span>
    </div>`;
  }

  async onClick(e) {
    const t = e.target.closest('[data-id]');
    if (!t) return;
    const id = +t.dataset.id;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'fav') {
      e.stopPropagation();
      const it = this.items.find((x) => x.id === id);
      it.fav = !it.fav;
      await api.setFav([id], it.fav);
      this.render();
      return;
    }
    if (act === 'sel' || e.ctrlKey || e.metaKey || (this.sel.size && !e.shiftKey)) {
      const s = new Set(this.sel);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      this.setSel([...s]);
      return;
    }
    if (e.shiftKey && this.sel.size) {
      const vis = this.visibleItems().map((i) => i.id);
      const last = [...this.sel].pop();
      const a = vis.indexOf(last);
      const b = vis.indexOf(id);
      this.setSel([...new Set([...this.sel, ...vis.slice(Math.min(a, b), Math.max(a, b) + 1)])]);
      return;
    }
    this.hooks.open([id]);
  }

  setSel(ids) {
    this.sel = new Set(ids);
    for (const el of $$('[data-id]', this.list)) el.classList.toggle('sel', this.sel.has(+el.dataset.id));
    this.list.classList.toggle('selecting', this.sel.size > 0);
    this.hooks.selectionChanged([...this.sel]);
  }

  selectAll() {
    this.setSel(this.visibleItems().map((i) => i.id));
  }
}

void h;
