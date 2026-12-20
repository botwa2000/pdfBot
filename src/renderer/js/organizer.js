// "Organize pages": every page as a tile in a gallery (like BoniGallery's photo grid).
// Select with click / Ctrl / Shift, drag to reorder, act on the selection from the dark bar.
import { icon } from './icons.js';
import { $, $$, h, esc, store, save, plural, toast, ask } from './util.js';
import { showMenu } from './menu.js';
import { displaySize, parseRanges, pageRotation } from './model.js';
import { thumbUrl } from './thumbs.js';
import { enableDragReorder } from './editor.js';

const SIZES = { small: 120, medium: 180, large: 280 };

export class Organizer {
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks; // { edit(i), extract(ids), insertMenu(anchor, at), print(ids), exportImages(ids), headerChanged() }
    this.doc = null;
    this.size = store('orgSize', 'medium');
    this.sel = new Set();
    this.anchor = null;
    this.root.innerHTML = `
      <div class="org-scroll" id="org-scroll" tabindex="-1">
        <div class="lib-head">
          <div><h1>Organize pages</h1><span class="muted" id="org-sub"></span></div>
          <div class="org-tools">
            <button class="btn-outline" id="org-insert" aria-haspopup="menu">${icon('plus', 16)}Insert${icon('chevron', 14)}</button>
            <button class="btn-outline" id="org-select" aria-haspopup="menu">${icon('checkbox', 16)}Select${icon('chevron', 14)}</button>
            <div class="seg" role="group" aria-label="Tile size" id="org-size">
              <button data-size="small" title="Small" aria-label="Small tiles">${icon('gridS')}</button>
              <button data-size="medium" title="Medium" aria-label="Medium tiles">${icon('gridM')}</button>
              <button data-size="large" title="Large" aria-label="Large tiles">${icon('gridL')}</button>
            </div>
          </div>
        </div>
        <p class="muted small org-help">Drag pages to reorder. Ctrl-click or Shift-click selects several. Double-click a page to edit it.</p>
        <div class="org-grid grid" id="org-grid" role="listbox" aria-multiselectable="true"></div>
      </div>
      <div class="selbar" id="org-selbar" hidden>
        <strong id="org-count"></strong>
        <button class="btn-ghost" data-a="rl" title="Rotate left">${icon('rotateLeft')}</button>
        <button class="btn-ghost" data-a="rr" title="Rotate right">${icon('rotate')}Rotate</button>
        <button class="btn-ghost" data-a="dup">${icon('duplicate')}Duplicate</button>
        <button class="btn-ghost" data-a="extract" title="Save the selected pages as a new PDF">${icon('extract')}Extract</button>
        <button class="btn-ghost" data-a="move" title="Move to a position">${icon('reverse')}Move</button>
        <button class="btn-ghost" data-a="more" aria-haspopup="menu">${icon('more')}</button>
        <button class="btn-ghost" data-a="del">${icon('trash')}Delete</button>
        <button class="btn-ghost" data-a="clear" aria-label="Clear selection">${icon('x')}</button>
      </div>`;
    this.grid = $('#org-grid', root);
    this.scroll = $('#org-scroll', root);
    for (const b of $$('#org-size button', root)) b.onclick = () => this.setSize(b.dataset.size);
    $('#org-insert', root).onclick = (e) => this.hooks.insertMenu(e.currentTarget, this.insertAt());
    $('#org-select', root).onclick = (e) => this.selectMenu(e.currentTarget);
    $('#org-selbar', root).addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (b) this.act(b.dataset.a, b);
    });
    this.grid.addEventListener('click', (e) => this.onClick(e));
    this.grid.addEventListener('dblclick', (e) => {
      const t = e.target.closest('.otile');
      if (t) this.hooks.edit(this.doc.pageIndex(t.dataset.id));
    });
    this.grid.addEventListener('contextmenu', (e) => {
      const t = e.target.closest('.otile');
      if (!t) return;
      e.preventDefault();
      if (!this.sel.has(t.dataset.id)) this.setSel([t.dataset.id]);
      this.moreMenu({ x: e.clientX, y: e.clientY }, true);
    });
    this.grid.addEventListener('keydown', (e) => {
      const t = e.target.closest('.otile');
      if (!t) return;
      const i = this.doc.pageIndex(t.dataset.id);
      if (e.key === 'Enter') this.hooks.edit(i);
      if (e.key === ' ') {
        e.preventDefault();
        this.toggle(t.dataset.id);
      }
      const cols = Math.max(1, Math.round(this.grid.clientWidth / (t.offsetWidth + 14)));
      const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
      if (move) {
        e.preventDefault();
        const next = this.doc.pages[Math.max(0, Math.min(this.doc.pages.length - 1, i + move))];
        const el = this.grid.querySelector(`[data-id="${next.id}"]`);
        el?.focus();
        if (e.shiftKey) this.setSel([...this.sel, next.id]);
      }
    });
    enableDragReorder(this.grid, '.otile', (ids, to) => this.doc.change(ids.length > 1 ? 'Move pages' : 'Move page', () => this.doc.movePages(ids, to)), { selected: () => [...this.sel] });
    this.obs = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) this.loadThumb(en.target);
    }, { root: this.scroll, rootMargin: '600px 0px' });
  }

  open(doc) {
    if (this.doc !== doc) {
      this.unsub?.();
      this.doc = doc;
      this.sel = new Set();
      this.unsub = doc.on(() => this.root.hidden || this.render());
    }
    this.render();
  }

  setSize(s) {
    this.size = s;
    save('orgSize', s);
    this.render();
  }

  render() {
    if (!this.doc) return;
    for (const b of $$('#org-size button', this.root)) b.setAttribute('aria-pressed', String(b.dataset.size === this.size));
    const ids = new Set(this.doc.pages.map((p) => p.id));
    this.sel = new Set([...this.sel].filter((id) => ids.has(id)));
    const tw = SIZES[this.size];
    this.grid.style.setProperty('--tw', `${tw}px`);
    const old = new Map($$('.otile', this.grid).map((el) => [el.dataset.id, el]));
    this.grid.innerHTML = '';
    this.doc.pages.forEach((p, i) => {
      let el = old.get(p.id);
      if (!el) {
        el = h(`<button class="otile" data-id="${p.id}" draggable="true" role="option"><span class="ot-img"><img alt="" draggable="false"></span><span class="chk">${icon('check', 14)}</span><span class="ot-n"></span><span class="ot-badges"></span></button>`);
        this.obs.observe(el);
      }
      const ds = displaySize(p);
      const ar = ds.w / ds.h;
      $('.ot-img', el).style.width = `${ar >= 1 ? tw : Math.round(tw * ar)}px`;
      $('.ot-img', el).style.height = `${ar >= 1 ? Math.round(tw / ar) : tw}px`;
      $('.ot-n', el).textContent = `${i + 1}`;
      const badges = [];
      if (!p.src && !p.fromImage) badges.push('Blank');
      if (pageRotation(p) !== (p.baseRot || 0)) badges.push(`${p.rot}°`);
      if (p.objects.some((o) => o.type === 'redact')) badges.push('Redacted');
      else if (p.objects.length) badges.push('Edited');
      $('.ot-badges', el).innerHTML = badges.map((b) => `<i>${esc(b)}</i>`).join('');
      el._page = p;
      el.classList.toggle('sel', this.sel.has(p.id));
      el.setAttribute('aria-selected', String(this.sel.has(p.id)));
      el.title = `Page ${i + 1}`;
      this.grid.appendChild(el);
      if (el._loaded) this.loadThumb(el);
    });
    this.grid.classList.toggle('selecting', this.sel.size > 0);
    $('#org-sub', this.root).textContent = `${plural(this.doc.pages.length, 'page')} · ${this.doc.name}`;
    this.updateBar();
  }

  async loadThumb(el) {
    el._loaded = true;
    const p = el._page;
    if (!p || !this.doc) return;
    const url = await thumbUrl(this.doc, p, SIZES[this.size] + 40);
    const img = $('img', el);
    if (url && img.src !== url) {
      img.onload = () => img.classList.add('loaded');
      img.src = url;
    }
  }

  insertAt() {
    if (!this.sel.size) return this.doc.pages.length;
    const idx = this.doc.pages.map((p, i) => (this.sel.has(p.id) ? i : -1)).filter((i) => i >= 0);
    return Math.max(...idx) + 1;
  }

  onClick(e) {
    const t = e.target.closest('.otile');
    if (!t) {
      if (e.target === this.grid) this.setSel([]);
      return;
    }
    const id = t.dataset.id;
    const i = this.doc.pageIndex(id);
    if (e.shiftKey && this.anchor !== null) {
      const a = Math.min(this.anchor, i);
      const b = Math.max(this.anchor, i);
      this.setSel(this.doc.pages.slice(a, b + 1).map((p) => p.id), false);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.target.closest('.chk')) this.toggle(id);
    else this.setSel([id]);
    this.anchor = i;
  }

  toggle(id) {
    const s = new Set(this.sel);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    this.setSel([...s]);
  }

  setSel(ids, resetAnchor = true) {
    this.sel = new Set(ids);
    if (resetAnchor && !ids.length) this.anchor = null;
    for (const el of $$('.otile', this.grid)) {
      el.classList.toggle('sel', this.sel.has(el.dataset.id));
      el.setAttribute('aria-selected', String(this.sel.has(el.dataset.id)));
    }
    this.grid.classList.toggle('selecting', this.sel.size > 0);
    this.updateBar();
  }

  selectAll() {
    this.setSel(this.doc.pages.map((p) => p.id));
  }

  selected() {
    return this.doc.pages.filter((p) => this.sel.has(p.id)).map((p) => p.id);
  }

  updateBar() {
    const n = this.sel.size;
    $('#org-selbar', this.root).hidden = n === 0;
    $('#org-count', this.root).textContent = `${plural(n, 'page')} selected`;
  }

  selectMenu(anchor) {
    const pick = (fn) => () => this.setSel(this.doc.pages.filter((p, i) => fn(i, p)).map((p) => p.id));
    showMenu(anchor, [
      { label: 'All pages', sub: 'Ctrl+A', run: () => this.selectAll() },
      { label: 'Odd pages', run: pick((i) => i % 2 === 0) },
      { label: 'Even pages', run: pick((i) => i % 2 === 1) },
      { label: 'Landscape pages', run: pick((i, p) => displaySize(p).w > displaySize(p).h) },
      { label: 'Pages…', run: async () => {
        const r = await ask({ title: 'Select pages', label: 'Page numbers or ranges', placeholder: 'e.g. 1-3, 7, 10-', ok: 'Select' });
        if (!r) return;
        const idx = parseRanges(r, this.doc.pages.length);
        if (!idx) return toast('Use page numbers like 1-3, 7, 10-');
        this.setSel(idx.map((i) => this.doc.pages[i].id));
      } },
      { label: 'Invert selection', run: pick((i, p) => !this.sel.has(p.id)) },
      'sep',
      { label: 'Clear selection', run: () => this.setSel([]) },
    ]);
  }

  moreMenu(anchor) {
    const ids = this.selected();
    showMenu(anchor, [
      { label: 'Rotate right', icon: 'rotate', run: () => this.act('rr') },
      { label: 'Rotate left', icon: 'rotateLeft', run: () => this.act('rl') },
      { label: 'Rotate 180°', icon: 'rotate', run: () => this.doc.change('Rotate pages', () => this.doc.rotatePages(ids, 180)) },
      { label: 'Duplicate', icon: 'duplicate', run: () => this.act('dup') },
      { label: 'Reverse order', icon: 'reverse', disabled: ids.length < 2, run: () => this.doc.change('Reverse pages', () => this.doc.reversePages(ids)) },
      { label: 'Move to start', icon: 'up', run: () => this.doc.change('Move pages', () => this.doc.movePages(ids, 0)) },
      { label: 'Move to end', icon: 'down', run: () => this.doc.change('Move pages', () => this.doc.movePages(ids, this.doc.pages.length)) },
      'sep',
      { label: 'Insert blank page after', icon: 'blank', run: () => this.hooks.insertBlank(this.insertAt()) },
      { label: 'Extract as new PDF…', icon: 'extract', run: () => this.hooks.extract(ids) },
      { label: 'Save as pictures…', icon: 'image', run: () => this.hooks.exportImages(ids) },
      { label: 'Print selected…', icon: 'print', run: () => this.hooks.print(ids) },
      'sep',
      { label: 'Delete', icon: 'trash', danger: true, run: () => this.act('del') },
    ], { dark: true });
  }

  async act(a, anchor) {
    const ids = this.selected();
    if (!ids.length) return;
    const d = this.doc;
    if (a === 'rl') d.change('Rotate pages', () => d.rotatePages(ids, -90));
    else if (a === 'rr') d.change('Rotate pages', () => d.rotatePages(ids, 90));
    else if (a === 'dup') d.change('Duplicate pages', () => d.duplicatePages(ids));
    else if (a === 'extract') this.hooks.extract(ids);
    else if (a === 'more') this.moreMenu(anchor);
    else if (a === 'clear') this.setSel([]);
    else if (a === 'move') {
      const r = await ask({ title: `Move ${plural(ids.length, 'page')}`, label: `Put them before page (1–${d.pages.length + 1})`, value: '1', ok: 'Move' });
      const n = parseInt(r, 10);
      if (!r || !(n >= 1 && n <= d.pages.length + 1)) return;
      d.change('Move pages', () => d.movePages(ids, n - 1));
    } else if (a === 'del') {
      if (ids.length >= d.pages.length) return toast('A document needs at least one page');
      d.change(ids.length > 1 ? `Delete ${ids.length} pages` : 'Delete page', () => d.deletePages(ids));
      this.setSel([]);
      toast(`${plural(ids.length, 'page')} deleted`, { action: { label: 'Undo', run: () => d.undo() } });
    }
  }
}
