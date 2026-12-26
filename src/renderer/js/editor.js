// The document editor: continuous page view with zoom, editing tools, selection,
// form filling, links, find, and the page sidebar.
import { icon } from './icons.js';
import { $, $$, h, esc, api, toast, store, save, clamp, debounce, ask, confirmBox } from './util.js';
import { showMenu } from './menu.js';
import { DocModel, clone, uid, pageRotation, displaySize, displayToNative, nativeToDisplay, objectBox, moveObject, resizeObject, parseLinkTarget } from './model.js';
import { renderPage, AnnotationMode, pageText, pageLinks, pageFields, destIndex, fontCss, STD_FONTS } from './engine.js';
import { inkPath, arrowHead, LINE_HEIGHT } from './exporter.js';
import { thumbUrl } from './thumbs.js';
import { session, addImageAsset, imageToPng } from './docs.js';
import { pageOcr, editableOcrLines, ocrHits } from './ocr.js';

const TEXT_TOOLS = ['edittext', 'highlight', 'underline', 'strike'];

export const TOOLS = [
  { id: 'select', label: 'Select', icon: 'cursor', key: 'v', tip: 'Select, move and resize (V)' },
  { id: 'hand', label: 'Pan', icon: 'hand', key: 'h', tip: 'Scroll by dragging (H, or hold Space)' },
  'sep',
  { id: 'edittext', label: 'Edit text', icon: 'editText', key: 'e', tip: 'Click any text in the document to change it (E)' },
  { id: 'text', label: 'Add text', icon: 'type', key: 't', tip: 'Click to add a text box (T)' },
  'sep',
  { id: 'highlight', label: 'Highlight', icon: 'highlight', key: 'l', tip: 'Drag over text to highlight it (L)' },
  { id: 'underline', label: 'Underline', icon: 'underline', key: 'u', tip: 'Drag over text to underline it (U)' },
  { id: 'strike', label: 'Strike', icon: 'strike', key: 'k', tip: 'Drag over text to strike it through (K)' },
  { id: 'draw', label: 'Draw', icon: 'pen', key: 'p', tip: 'Draw freehand (P)' },
  { id: 'shape', label: 'Shapes', icon: 'shapes', key: 'r', tip: 'Rectangle, ellipse, line, arrow (R)', menu: true },
  'sep',
  { id: 'image', label: 'Picture', icon: 'image', key: 'i', tip: 'Insert a picture (I) — you can also paste one', action: true },
  { id: 'signature', label: 'Sign', icon: 'signature', key: 's', tip: 'Add your signature (S)', action: true },
  { id: 'stamp', label: 'Stamp', icon: 'stamp', key: 'm', tip: 'Approved, Draft, Confidential… (M)', menu: true },
  { id: 'note', label: 'Comment', icon: 'note', key: 'n', tip: 'Click to add a comment (N)' },
  { id: 'link', label: 'Link', icon: 'link', key: 'j', tip: 'Drag over an area to link it to a web page or another page (J)' },
  'sep',
  { id: 'whiteout', label: 'Whiteout', icon: 'whiteout', key: 'w', tip: 'Cover something with white (W)' },
  { id: 'redact', label: 'Redact', icon: 'redact', key: 'x', tip: 'Black out and permanently remove content (X)' },
  { id: 'crop', label: 'Crop', icon: 'crop', key: 'c', tip: 'Drag to crop the page (C)' },
];

export const SHAPES = [
  { id: 'rect', label: 'Rectangle', icon: 'square' },
  { id: 'ellipse', label: 'Ellipse', icon: 'circle' },
  { id: 'line', label: 'Line', icon: 'line' },
  { id: 'arrow', label: 'Arrow', icon: 'arrow' },
];

export const STAMPS = [
  { text: 'APPROVED', color: '#2e7d32' },
  { text: 'REVIEWED', color: '#1565c0' },
  { text: 'DRAFT', color: '#6d4c41' },
  { text: 'CONFIDENTIAL', color: '#c62828' },
  { text: 'FINAL', color: '#2e7d32' },
  { text: 'PAID', color: '#2e7d32' },
  { text: 'REJECTED', color: '#c62828' },
  { text: 'VOID', color: '#c62828' },
  { text: 'FOR COMMENT', color: '#ef6c00' },
  { text: 'COPY', color: '#455a64' },
];

export const DEFAULT_STYLES = {
  text: { font: 'helv', size: 12, color: '#111111', bold: false, italic: false, underline: false, align: 'left', bg: null, opacity: 1 },
  highlight: { color: '#ffe14d', opacity: 0.45 },
  underline: { color: '#e53935', opacity: 1 },
  strike: { color: '#e53935', opacity: 1 },
  draw: { stroke: '#2563eb', width: 2.5, opacity: 1 },
  rect: { stroke: '#e53935', fill: null, width: 2, opacity: 1 },
  ellipse: { stroke: '#e53935', fill: null, width: 2, opacity: 1 },
  line: { stroke: '#e53935', width: 2, opacity: 1 },
  arrow: { stroke: '#e53935', width: 2, opacity: 1 },
  whiteout: { fill: '#ffffff' },
  note: { color: '#f5c400' },
  stamp: { color: '#2e7d32' },
};

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 6;
const GAP = 18;
const PAD = 24;

/** Swatch sets used by the colour pickers. */
export const PALETTE = ['#111111', '#5b6470', '#ffffff', '#e53935', '#ef6c00', '#f9a825', '#2e7d32', '#00897b', '#1e88e5', '#2563eb', '#5e35b1', '#d81b60'];
export const HIGHLIGHTS = ['#ffe14d', '#a5f3a1', '#9cd2ff', '#ffb3d9', '#ffcc80', '#d1b3ff'];

export class Editor {
  /**
   * @param {HTMLElement} root  #view-editor
   * @param {object} hooks { propsChanged(), headerChanged(), openSignature(), openStampDialog(), onPagesMode() }
   */
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.doc = null;
    this.zoom = 1;
    this.fit = store('fit', 'width');
    this.tool = 'select';
    this.shape = store('shape', 'rect');
    this.styles = { ...clone(DEFAULT_STYLES), ...store('styles', {}) };
    for (const k of Object.keys(DEFAULT_STYLES)) this.styles[k] = { ...DEFAULT_STYLES[k], ...(this.styles[k] || {}) };
    this.sel = [];
    this.editing = null;
    this.current = 0;
    this.frames = new Map(); // page id → frame element
    this.overlaySig = new Map();
    this.layoutKey = '';
    this.leftTab = store('leftTab', 'pages');
    this.leftOpen = store('leftOpen', true);
    this.propsOpen = store('propsOpen', true);
    this.find = { open: false, q: '', hits: [], at: -1 };
    this.clipboard = null;
    this.spaceDown = false;
    this.build();
  }

  // ---------------------------------------------------------------- layout
  build() {
    this.root.innerHTML = `
      <div class="ed-left" id="ed-left">
        <div class="ed-left-head">
          <div class="seg seg-sm" role="group" aria-label="Sidebar">
            <button data-tab="pages" title="Pages">${icon('pages', 16)}</button>
            <button data-tab="outline" title="Bookmarks">${icon('bookmark', 16)}</button>
            <button data-tab="comments" title="Comments">${icon('note', 16)}</button>
          </div>
        </div>
        <div class="ed-left-body" id="ed-left-body"></div>
      </div>
      <div class="ed-center">
        <div class="ed-tools" id="ed-tools" role="toolbar" aria-label="Editing tools"></div>
        <div class="ed-findbar" id="ed-findbar" hidden>
          <span data-icon="search"></span>
          <input id="find-input" type="search" placeholder="Find in document" autocomplete="off" spellcheck="false">
          <span class="muted small" id="find-count"></span>
          <button class="btn-ghost btn-sm icon-btn" id="find-prev" title="Previous (Shift+Enter)">${icon('up', 16)}</button>
          <button class="btn-ghost btn-sm icon-btn" id="find-next" title="Next (Enter)">${icon('down', 16)}</button>
          <button class="btn-outline btn-sm" id="find-hl" title="Highlight every match">${icon('highlight', 15)}Highlight all</button>
          <button class="btn-outline btn-sm" id="find-redact" title="Mark every match for redaction">${icon('redact', 15)}Redact all</button>
          <button class="btn-ghost btn-sm icon-btn" id="find-close" title="Close (Esc)">${icon('x', 16)}</button>
        </div>
        <div class="ed-stage" id="ed-stage" tabindex="-1"><div class="ed-pages" id="ed-pages"></div></div>
        <div class="ed-zoom" id="ed-zoom">
          <button class="z-btn" id="z-prev" title="Previous page">${icon('up', 16)}</button>
          <span class="z-page"><input id="z-page" inputmode="numeric" aria-label="Page number"><span id="z-total"></span></span>
          <button class="z-btn" id="z-next" title="Next page">${icon('down', 16)}</button>
          <span class="z-sep"></span>
          <button class="z-btn" id="z-out" title="Zoom out (Ctrl −)">${icon('zoomOut', 16)}</button>
          <button class="z-pct" id="z-pct" title="Zoom options"></button>
          <button class="z-btn" id="z-in" title="Zoom in (Ctrl +)">${icon('zoomIn', 16)}</button>
          <span class="z-sep"></span>
          <button class="z-btn" id="z-fitw" title="Fit width (Ctrl 0)">${icon('fitWidth', 16)}</button>
          <button class="z-btn" id="z-fitp" title="Fit page (Ctrl 9)">${icon('fitPage', 16)}</button>
        </div>
      </div>
      <aside class="ed-props" id="ed-props" aria-label="Properties"></aside>`;
    for (const el of $$('[data-icon]', this.root)) el.innerHTML = icon(el.dataset.icon, 16);
    this.stage = $('#ed-stage', this.root);
    this.pagesEl = $('#ed-pages', this.root);
    this.propsEl = $('#ed-props', this.root);
    this.leftEl = $('#ed-left', this.root);
    this.leftBody = $('#ed-left-body', this.root);
    this.buildTools();

    $$('[data-tab]', this.root).forEach((b) => (b.onclick = () => this.setLeftTab(b.dataset.tab)));
    $('#z-in', this.root).onclick = () => this.setZoom(this.zoom * 1.2);
    $('#z-out', this.root).onclick = () => this.setZoom(this.zoom / 1.2);
    $('#z-fitw', this.root).onclick = () => this.setFit('width');
    $('#z-fitp', this.root).onclick = () => this.setFit('page');
    $('#z-pct', this.root).onclick = (e) => this.zoomMenu(e.currentTarget);
    $('#z-prev', this.root).onclick = () => this.goTo(this.current - 1);
    $('#z-next', this.root).onclick = () => this.goTo(this.current + 1);
    const zp = $('#z-page', this.root);
    zp.onkeydown = (e) => {
      if (e.key === 'Enter') {
        this.goTo((parseInt(zp.value, 10) || 1) - 1);
        this.stage.focus();
      }
    };
    zp.onfocus = () => zp.select();

    // Find
    const fi = $('#find-input', this.root);
    fi.oninput = debounce(() => this.runFind(fi.value), 250);
    fi.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.findStep(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.toggleFind(false);
      }
    };
    $('#find-next', this.root).onclick = () => this.findStep(1);
    $('#find-prev', this.root).onclick = () => this.findStep(-1);
    $('#find-close', this.root).onclick = () => this.toggleFind(false);
    $('#find-hl', this.root).onclick = () => this.markAllHits('highlight');
    $('#find-redact', this.root).onclick = () => this.markAllHits('redact');

    // Stage interactions
    this.stage.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.stage.addEventListener('pointermove', (e) => this.onHover(e));
    this.stage.addEventListener('dblclick', (e) => this.onDblClick(e));
    this.stage.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.stage.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.stage.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0018);
      this.setZoom(this.zoom * f, { x: e.clientX, y: e.clientY });
    }, { passive: false });
    new ResizeObserver(debounce(() => this.doc && this.fit && this.applyFit(), 120)).observe(this.stage);

    this.visible = new IntersectionObserver((entries) => {
      for (const en of entries) {
        const f = en.target;
        f._visible = en.isIntersecting;
        if (en.isIntersecting) this.paintFrame(f);
      }
    }, { root: this.stage, rootMargin: '900px 0px' });
    this.far = new IntersectionObserver((entries) => {
      for (const en of entries) if (!en.isIntersecting) this.unpaintFrame(en.target);
    }, { root: this.stage, rootMargin: '3500px 0px' });
  }

  buildTools() {
    const bar = $('#ed-tools', this.root);
    bar.innerHTML = TOOLS.map((t) => (t === 'sep'
      ? '<span class="tool-sep"></span>'
      : `<button class="tool" data-tool="${t.id}" title="${esc(t.tip)}" aria-pressed="false">${icon(t.id === 'shape' ? SHAPES.find((s) => s.id === this.shape).icon : t.icon, 18)}<span>${esc(t.label)}</span>${t.menu ? `<i class="tool-more">${icon('chevron', 12)}</i>` : ''}</button>`)).join('');
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tool]');
      if (!b) return;
      const id = b.dataset.tool;
      if (id === 'shape') {
        if (e.target.closest('.tool-more') || this.tool === 'shape') return this.shapeMenu(b);
        return this.setTool('shape');
      }
      if (id === 'stamp') return this.stampMenu(b);
      if (id === 'image') return this.insertImage();
      if (id === 'signature') return this.hooks.openSignature();
      this.setTool(id);
    });
  }

  shapeMenu(anchor) {
    showMenu(anchor, SHAPES.map((s) => ({ label: s.label, icon: s.icon, run: () => {
      this.shape = s.id;
      save('shape', s.id);
      $('[data-tool="shape"] svg', this.root).outerHTML = icon(s.icon, 18);
      this.setTool('shape');
    } })));
  }

  stampMenu(anchor) {
    const custom = store('customStamps', []);
    showMenu(anchor, [
      ...STAMPS.map((s) => ({ label: s.text, icon: 'stamp', run: () => this.placeStamp(s) })),
      ...(custom.length ? ['sep', ...custom.map((s) => ({ label: s.text, icon: 'stamp', run: () => this.placeStamp(s) }))] : []),
      'sep',
      { label: 'Date stamp', icon: 'clock', run: () => this.placeStamp({ text: 'RECEIVED', color: '#1565c0', sub: new Date().toLocaleDateString() }) },
      { label: 'Custom stamp…', icon: 'plus', run: () => this.hooks.openStampDialog() },
    ]);
  }

  setLeftTab(tab) {
    this.leftTab = tab;
    save('leftTab', tab);
    if (!this.leftOpen) this.toggleLeft(true);
    this.renderLeft();
  }

  toggleLeft(on = !this.leftOpen) {
    this.leftOpen = on;
    save('leftOpen', on);
    this.leftEl.hidden = !on;
    this.hooks.headerChanged();
  }

  toggleProps(on = !this.propsOpen) {
    this.propsOpen = on;
    save('propsOpen', on);
    this.propsEl.hidden = !on;
    this.hooks.headerChanged();
  }

  // ---------------------------------------------------------------- document
  open(doc) {
    if (this.doc === doc) return this.relayout();
    if (this.doc) this.doc.view = { zoom: this.zoom, fit: this.fit, current: this.current };
    this.unsub?.();
    this.doc = doc;
    this.sel = [];
    this.editing = null;
    this.find = { open: false, q: '', hits: [], at: -1 };
    $('#ed-findbar', this.root).hidden = true;
    this.unsub = doc.on((e) => this.onModel(e));
    this.overlaySig.clear();
    this.layoutKey = '';
    const v = doc.view || {};
    this.fit = v.fit !== undefined ? v.fit : store('fit', 'width');
    this.zoom = v.zoom || 1;
    this.leftEl.hidden = !this.leftOpen;
    this.propsEl.hidden = !this.propsOpen;
    this.relayout(v.current || 0);
    this.renderLeft();
    this.refreshProps();
    this.setTool('select');
  }

  close() {
    this.unsub?.();
    this.doc = null;
    this.pagesEl.innerHTML = '';
    this.frames.clear();
  }

  onModel(e) {
    if (!this.doc) return;
    // Drop selections of objects that no longer exist.
    this.sel = this.sel.filter((id) => this.doc.findObject(id));
    if (e.saved) {
      this.hooks.headerChanged();
      return;
    }
    if (e.ocr && TEXT_TOOLS.includes(this.tool)) for (const f of this.frames.values()) if (f._visible) this.loadTextLayer(f, f._page);
    const key = this.doc.pages.map((p) => `${p.id}:${pageRotation(p)}:${p.w}x${p.h}`).join(',');
    if (key !== this.layoutKey) this.relayout(this.current);
    else this.refreshOverlays();
    if (!this.silentLeft) this.renderLeftSoon();
    this.refreshProps();
    this.hooks.headerChanged();
  }

  change(label, fn, opts) {
    if (!this.doc || this.doc.readOnlyEdits) return null;
    return this.doc.change(label, fn, opts);
  }

  get page() {
    return this.doc?.pages[this.current] || null;
  }

  // ---------------------------------------------------------------- zoom & layout
  maxDisplayWidth() {
    return Math.max(...this.doc.pages.map((p) => displaySize(p).w), 1);
  }

  applyFit() {
    if (!this.doc || !this.fit) return;
    const sw = this.stage.clientWidth - PAD * 2 - 12;
    const shh = this.stage.clientHeight - PAD * 2;
    let z;
    if (this.fit === 'width') z = sw / this.maxDisplayWidth();
    else {
      const p = this.page || this.doc.pages[0];
      const ds = displaySize(p);
      z = Math.min(sw / ds.w, shh / ds.h);
    }
    this.setZoom(z, { keepFit: true });
  }

  setFit(mode) {
    this.fit = mode;
    save('fit', mode);
    this.applyFit();
  }

  setZoom(z, { anchor = null, keepFit = false, x, y } = {}) {
    if (!this.doc) return;
    z = clamp(z, MIN_ZOOM, MAX_ZOOM);
    if (!keepFit) {
      this.fit = null;
      save('fit', null);
    }
    if (Math.abs(z - this.zoom) < 0.0005 && this.layoutKey) return this.updateZoomUi();
    // Keep the point under the cursor (or the stage centre) in place.
    const r = this.stage.getBoundingClientRect();
    const px = (x ?? r.left + r.width / 2) - r.left;
    const py = (y ?? r.top + r.height / 2) - r.top;
    const fx = (this.stage.scrollLeft + px) / Math.max(1, this.pagesEl.scrollWidth);
    const fy = (this.stage.scrollTop + py) / Math.max(1, this.pagesEl.scrollHeight);
    this.zoom = z;
    this.layout();
    this.stage.scrollLeft = fx * this.pagesEl.scrollWidth - px;
    this.stage.scrollTop = fy * this.pagesEl.scrollHeight - py;
    this.repaintSoon();
    void anchor;
  }

  updateZoomUi() {
    $('#z-pct', this.root).textContent = `${Math.round(this.zoom * 100)}%`;
    $('#z-fitw', this.root).setAttribute('aria-pressed', String(this.fit === 'width'));
    $('#z-fitp', this.root).setAttribute('aria-pressed', String(this.fit === 'page'));
    $('#z-total', this.root).textContent = `/ ${this.doc?.pages.length || 0}`;
    const zp = $('#z-page', this.root);
    if (document.activeElement !== zp) zp.value = String(this.current + 1);
  }

  zoomMenu(anchor) {
    const set = (z) => () => this.setZoom(z);
    showMenu(anchor, [
      { label: 'Fit width', icon: 'fitWidth', run: () => this.setFit('width') },
      { label: 'Fit page', icon: 'fitPage', run: () => this.setFit('page') },
      'sep',
      ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((z) => ({ label: `${z * 100}%`, checked: Math.abs(this.zoom - z) < 0.01, run: set(z) })),
    ], { align: 'left' });
  }

  /** Rebuilds page frames (after pages were added, removed, rotated or reordered). */
  relayout(goTo = null) {
    if (!this.doc) return;
    const keepId = goTo === null ? this.page?.id : this.doc.pages[clamp(goTo, 0, this.doc.pages.length - 1)]?.id;
    for (const f of this.frames.values()) {
      this.visible.unobserve(f);
      this.far.unobserve(f);
    }
    this.frames.clear();
    this.overlaySig.clear();
    this.pagesEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    this.doc.pages.forEach((p) => {
      const f = h(`<div class="pg" data-id="${p.id}">
        <div class="pg-inner">
          <canvas class="pg-canvas"></canvas>
          <div class="pg-links"></div>
          <svg class="pg-svg" xmlns="http://www.w3.org/2000/svg"></svg>
          <div class="pg-text"></div>
          <div class="pg-objs"></div>
          <div class="pg-forms"></div>
          <div class="pg-hits"></div>
          <div class="pg-sel"></div>
          <div class="pg-crop"></div>
        </div>
        <div class="pg-extras"></div>
        <span class="pg-num"></span>
      </div>`);
      f._page = p;
      this.frames.set(p.id, f);
      frag.appendChild(f);
    });
    this.pagesEl.appendChild(frag);
    this.layoutKey = this.doc.pages.map((p) => `${p.id}:${pageRotation(p)}:${p.w}x${p.h}`).join(',');
    if (this.fit) this.applyFit();
    this.layout();
    for (const f of this.frames.values()) {
      this.visible.observe(f);
      this.far.observe(f);
    }
    const idx = keepId ? this.doc.pageIndex(keepId) : 0;
    this.current = Math.max(0, idx);
    this.scrollToPage(this.current, { instant: true });
    this.refreshOverlays(true);
    this.updateZoomUi();
  }

  /** Sizes every frame for the current zoom. */
  layout() {
    const z = this.zoom;
    this.pagesEl.style.setProperty('--z', z);
    this.pagesEl.style.setProperty('--iz', 1 / z);
    this.doc.pages.forEach((p, i) => {
      const f = this.frames.get(p.id);
      if (!f) return;
      const ds = displaySize(p);
      f.style.width = `${ds.w * z}px`;
      f.style.height = `${ds.h * z}px`;
      const inner = f.firstElementChild;
      inner.style.width = `${p.w}px`;
      inner.style.height = `${p.h}px`;
      inner.style.transform = pageTransform(p, z);
      const svg = $('.pg-svg', f);
      svg.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`);
      svg.setAttribute('width', p.w);
      svg.setAttribute('height', p.h);
      $('.pg-num', f).textContent = `${i + 1}`;
      this.renderExtras(f, p, i);
    });
    this.updateZoomUi();
  }

  repaintSoon = debounce(() => {
    for (const f of this.frames.values()) if (f._visible) this.paintFrame(f);
  }, 160);

  async paintFrame(f) {
    const p = f._page;
    if (!this.doc || !p) return;
    if (!this.overlaySig.has(p.id)) this.renderOverlay(p);
    const dpr = window.devicePixelRatio || 1;
    const key = `${this.zoom.toFixed(4)}@${dpr}`;
    if (f._painted === key || f._painting === key) return;
    f._painting = key;
    const canvas = $('.pg-canvas', f);
    if (!p.src) {
      canvas.width = 2;
      canvas.height = 2;
      const c = canvas.getContext('2d');
      c.fillStyle = '#fff';
      c.fillRect(0, 0, 2, 2);
      f._painted = key;
      f._painting = null;
      if (TEXT_TOOLS.includes(this.tool)) this.loadTextLayer(f, p);
      return;
    }
    const src = this.doc.sources.get(p.src);
    let fields = [];
    if (p.src === this.doc.baseSrc) {
      fields = await this.fieldsFor(p).catch(() => []);
    }
    this.loadLinks(f, p);
    const zoom = this.zoom;
    const ok = await renderPage(src, p.index, canvas, zoom, {
      priority: f._visible ? 2 : 0,
      annotationMode: fields.length ? AnnotationMode.ENABLE_FORMS : AnnotationMode.ENABLE,
      isCancelled: () => f._painting !== key || !this.frames.has(p.id),
      dpr,
    }).catch((e) => {
      console.warn('render failed', e);
      return false;
    });
    if (f._painting === key) {
      f._painting = null;
      if (ok) f._painted = key;
    }
    if (TEXT_TOOLS.includes(this.tool)) this.loadTextLayer(f, p);
  }

  unpaintFrame(f) {
    const c = $('.pg-canvas', f);
    if (c && c.width > 2) {
      c.width = 0;
      c.height = 0;
      f._painted = null;
    }
  }

  /** Watermark and header/footer previews, drawn in the page's on-screen orientation. */
  renderExtras(f, p, i) {
    const box = $('.pg-extras', f);
    const z = this.zoom;
    const ds = displaySize(p);
    let html = '';
    const wm = this.doc.watermark;
    if (wm && inPages(wm.pages, i, this.doc.pages.length)) {
      html += `<div class="wm" style="font:${wm.bold !== false ? 'bold ' : ''}${(wm.size || 60) * z}px ${esc(fontCss(wm.font || 'helv'))};color:${esc(wm.color || '#d32f2f')};opacity:${wm.opacity ?? 0.2};transform:translate(-50%,-50%) rotate(${-(wm.angle ?? 45)}deg)">${esc(wm.text || '')}</div>`;
    }
    const hf = this.doc.headerFooter;
    if (hf && inPages(hf.pages, i, this.doc.pages.length)) {
      const n = i + (hf.start || 1);
      const total = this.doc.pages.length + (hf.start || 1) - 1;
      const vars = { n, total, title: this.doc.meta.title, file: this.doc.name, date: new Date().toLocaleDateString() };
      const m = (hf.margin ?? 28) * z;
      const fs = (hf.size || 10) * z;
      for (const where of ['header', 'footer']) {
        for (const al of ['left', 'center', 'right']) {
          const t = hf[where]?.[al];
          if (!t) continue;
          const pos = where === 'header' ? `top:${m}px` : `bottom:${m - fs * 0.22}px`;
          const hor = al === 'left' ? `left:${m}px` : al === 'right' ? `right:${m}px` : 'left:0;right:0;text-align:center';
          html += `<div class="hf" style="${pos};${hor};font-size:${fs}px;color:${esc(hf.color || '#333')};font-family:${esc(fontCss(hf.font || 'helv'))}">${esc(fill(t, vars))}</div>`;
        }
      }
    }
    box.innerHTML = html;
    void ds;
  }

  // ---------------------------------------------------------------- overlays
  refreshOverlays(force = false) {
    if (!this.doc) return;
    this.doc.pages.forEach((p, i) => {
      const f = this.frames.get(p.id);
      if (!f) return;
      f._page = p;
      this.renderExtras(f, p, i);
      $('.pg-num', f).textContent = `${i + 1}`;
      this.renderOverlay(p, force);
    });
  }

  renderOverlay(p, force = false) {
    const f = this.frames.get(p.id);
    if (!f) return;
    const sig = JSON.stringify([p.objects, p.crop, this.sel, this.editing, this.tool]);
    if (!force && this.overlaySig.get(p.id) === sig) return;
    this.overlaySig.set(p.id, sig);
    const svg = $('.pg-svg', f);
    const objs = $('.pg-objs', f);
    const editingEl = this.editing ? objs.querySelector(`[data-id="${this.editing}"]`) : null;
    let s = '<defs><pattern id="rd" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#111"/><rect width="2" height="6" fill="#3a3a3a"/></pattern></defs>';
    const html = [];
    for (const o of p.objects) {
      s += svgFor(o);
      const hEl = htmlFor(o, this.doc);
      if (hEl) html.push([o, hEl]);
    }
    svg.innerHTML = s;
    // Rebuild HTML objects, but keep the one being typed in (so the caret stays put).
    for (const el of [...objs.children]) if (el !== editingEl) el.remove();
    for (const [o, markup] of html) {
      if (editingEl && o.id === this.editing) {
        positionObj(editingEl, o);
        continue;
      }
      objs.insertAdjacentHTML('beforeend', markup);
    }
    // keep z-order
    if (editingEl) {
      const order = p.objects.map((o) => o.id);
      // Never move the element being typed in: moving a focused node blurs it.
      const sorted = [...objs.children].sort((a, b) => order.indexOf(a.dataset.id) - order.indexOf(b.dataset.id));
      const at = sorted.indexOf(editingEl);
      sorted.slice(0, at).forEach((el) => objs.insertBefore(el, editingEl));
      sorted.slice(at + 1).forEach((el) => objs.appendChild(el));
    }
    this.renderSelection(p);
    this.renderCrop(p);
  }

  renderSelection(p) {
    const f = this.frames.get(p.id);
    const box = $('.pg-sel', f);
    const sel = p.objects.filter((o) => this.sel.includes(o.id));
    if (!sel.length) {
      box.innerHTML = '';
      return;
    }
    let out = '';
    for (const o of sel) {
      const b = objectBox(o);
      const isLine = o.type === 'line' || o.type === 'arrow';
      const resizable = sel.length === 1 && !['note', 'highlight', 'underline', 'strike'].includes(o.type) && o.id !== this.editing;
      out += `<div class="sel-box${o.id === this.editing ? ' editing' : ''}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px" data-sel="${o.id}">`;
      if (resizable && !isLine) out += ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((k) => `<i class="hd hd-${k}" data-h="${k}"></i>`).join('');
      out += '</div>';
      if (resizable && isLine) {
        out += `<i class="hd hd-pt" data-h="p1" style="left:${o.x1}px;top:${o.y1}px"></i><i class="hd hd-pt" data-h="p2" style="left:${o.x2}px;top:${o.y2}px"></i>`;
      }
    }
    box.innerHTML = out;
  }

  renderCrop(p) {
    const f = this.frames.get(p.id);
    const el = $('.pg-crop', f);
    if (!p.crop) {
      el.innerHTML = '';
      return;
    }
    const c = p.crop;
    el.innerHTML = `<div class="crop-box" style="left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px"></div>`;
  }

  async fieldsFor(p) {
    const src = this.doc.sources.get(p.src);
    src.fields ||= new Map();
    if (!src.fields.has(p.index)) src.fields.set(p.index, pageFields(src, p.index).catch(() => []));
    const fields = await src.fields.get(p.index);
    const f = this.frames.get(p.id);
    if (f && !f._formsBuilt && fields.length) {
      f._formsBuilt = true;
      this.renderForms(f, p, fields);
    }
    return fields;
  }

  renderForms(f, p, fields) {
    const box = $('.pg-forms', f);
    box.innerHTML = '';
    this.doc.hasForms = true;
    const forms = this.doc.forms;
    for (const fl of fields) {
      const r = fl.rect;
      const v = Object.prototype.hasOwnProperty.call(forms, fl.name) ? forms[fl.name] : fl.value;
      let el;
      const fs = fl.size || clamp(r.h * 0.62, 6, 13);
      if (fl.type === 'text') {
        el = fl.multiline ? document.createElement('textarea') : document.createElement('input');
        el.value = v ?? '';
        if (fl.maxLen) el.maxLength = fl.maxLen;
        el.style.fontSize = `${fs}px`;
        el.spellcheck = false;
        el.addEventListener('input', () => this.change('Fill in form', () => (this.doc.forms[fl.name] = el.value), { merge: `form:${fl.name}` }));
      } else if (fl.type === 'checkbox') {
        el = document.createElement('input');
        el.type = 'checkbox';
        el.checked = !!v;
        el.addEventListener('change', () => this.change('Fill in form', () => (this.doc.forms[fl.name] = el.checked)));
      } else if (fl.type === 'radio') {
        el = document.createElement('input');
        el.type = 'radio';
        el.name = `${this.doc.key}:${fl.name}`;
        el.checked = v === fl.exportValue;
        el.addEventListener('change', () => el.checked && this.change('Fill in form', () => (this.doc.forms[fl.name] = fl.exportValue)));
      } else if (fl.type === 'select') {
        el = document.createElement('select');
        el.innerHTML = `<option value=""></option>${fl.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}`;
        el.value = v ?? '';
        el.style.fontSize = `${fs}px`;
        el.addEventListener('change', () => this.change('Fill in form', () => (this.doc.forms[fl.name] = el.value)));
      }
      if (!el) continue;
      el.className = 'ff';
      el.dataset.field = fl.name;
      el.disabled = fl.readOnly;
      el.title = fl.name;
      Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      box.appendChild(el);
    }
    this.hooks.propsChanged();
  }

  /** Puts form values back into the inputs (after undo/redo). */
  syncForms() {
    for (const f of this.frames.values()) {
      for (const el of $$('.ff', f)) {
        const name = el.dataset.field;
        if (!Object.prototype.hasOwnProperty.call(this.doc.forms, name)) continue;
        const v = this.doc.forms[name];
        if (el.type === 'checkbox') el.checked = !!v;
        else if (el.type === 'radio') el.checked = false;
        else if (document.activeElement !== el) el.value = v ?? '';
      }
    }
  }

  async loadLinks(f, p) {
    if (f._links) return;
    f._links = true;
    const src = this.doc.sources.get(p.src);
    const links = await pageLinks(src, p.index).catch(() => []);
    $('.pg-links', f).innerHTML = links.map((l, i) => `<a class="lk" data-link="${i}" title="${esc(l.url || 'Go to page')}" style="left:${l.x}px;top:${l.y}px;width:${l.w}px;height:${l.h}px"></a>`).join('');
    f._linkData = links;
  }

  /** Lines of text that can be clicked (edit text) or dragged over (highlight): the page's own and OCR text. */
  async loadTextLayer(f, p) {
    const ocr = pageOcr(this.doc, p);
    if (f._textBuilt && f._textOcr === ocr) return;
    f._textBuilt = true;
    f._textOcr = ocr;
    const own = p.src ? await pageText(this.doc.sources.get(p.src), p.index).catch(() => []) : [];
    const lines = [...own, ...editableOcrLines(this.doc, p)];
    f._lines = lines;
    $('.pg-text', f).innerHTML = lines.map((l, i) => `<div class="tl" data-line="${i}" style="left:${l.x}px;top:${l.y}px;width:${l.w}px;height:${l.h}px"></div>`).join('');
  }

  // ---------------------------------------------------------------- navigation
  onScroll() {
    if (!this.doc) return;
    const r = this.stage.getBoundingClientRect();
    const mid = r.top + Math.min(r.height * 0.4, 300);
    let best = this.current;
    for (const [id, f] of this.frames) {
      if (!f._visible) continue;
      const fr = f.getBoundingClientRect();
      if (fr.top <= mid && fr.bottom >= mid - GAP) {
        best = this.doc.pageIndex(id);
        break;
      }
    }
    if (best !== this.current && best >= 0) {
      this.current = best;
      this.updateZoomUi();
      this.markCurrentThumb();
      this.refreshPropsSoon();
    }
  }

  scrollToPage(i, { instant = false } = {}) {
    const p = this.doc?.pages[i];
    if (!p) return;
    const f = this.frames.get(p.id);
    if (!f) return;
    this.stage.scrollTo({ top: f.offsetTop - PAD + 2, behavior: instant ? 'instant' : 'smooth' });
  }

  goTo(i) {
    if (!this.doc) return;
    i = clamp(i, 0, this.doc.pages.length - 1);
    this.current = i;
    this.scrollToPage(i);
    this.updateZoomUi();
    this.markCurrentThumb();
    this.refreshPropsSoon();
  }

  /** Scrolls so that a point in page space is visible. */
  reveal(p, x, y) {
    const f = this.frames.get(p.id);
    if (!f) return;
    const d = nativeToDisplay(p, x, y);
    const top = f.offsetTop + d.y * this.zoom - this.stage.clientHeight / 3;
    const left = f.offsetLeft + d.x * this.zoom - this.stage.clientWidth / 2;
    this.stage.scrollTo({ top, left: Math.max(0, left), behavior: 'smooth' });
  }

  // ---------------------------------------------------------------- tools
  setTool(id) {
    if (this.editing) this.stopEditing();
    this.tool = id;
    for (const b of $$('[data-tool]', this.root)) b.setAttribute('aria-pressed', String(b.dataset.tool === id));
    this.stage.dataset.tool = id === 'shape' ? `shape-${this.shape}` : id;
    if (TEXT_TOOLS.includes(id)) for (const f of this.frames.values()) if (f._visible) this.loadTextLayer(f, f._page);
    if (id !== 'select') this.select([]);
    this.refreshProps();
  }

  /** Style for the current tool (or for the selection). */
  styleKey(o = null) {
    const t = o ? o.type : this.tool === 'shape' ? this.shape : this.tool === 'edittext' ? 'text' : this.tool;
    return DEFAULT_STYLES[t] ? t : t === 'ink' ? 'draw' : null;
  }

  setStyle(key, patch) {
    this.styles[key] = { ...this.styles[key], ...patch };
    save('styles', this.styles);
  }

  select(ids, { keepEditing = false } = {}) {
    if (this.editing && !keepEditing && !ids.includes(this.editing)) this.stopEditing();
    this.sel = ids;
    for (const p of this.doc?.pages || []) this.renderSelection(p);
    for (const p of this.doc?.pages || []) this.overlaySig.set(p.id, JSON.stringify([p.objects, p.crop, this.sel, this.editing, this.tool]));
    this.refreshProps();
  }

  selected() {
    return this.sel.map((id) => this.doc.findObject(id)).filter(Boolean);
  }

  // ---------------------------------------------------------------- pointer
  pointFor(e, f) {
    const p = f._page;
    const r = f.getBoundingClientRect();
    const dx = (e.clientX - r.left) / this.zoom;
    const dy = (e.clientY - r.top) / this.zoom;
    return displayToNative(p, dx, dy);
  }

  frameAt(e) {
    const f = e.target.closest?.('.pg');
    if (f) return f;
    // Pointer captured or between pages: find by coordinates.
    for (const fr of this.frames.values()) {
      const r = fr.getBoundingClientRect();
      if (e.clientY >= r.top - GAP / 2 && e.clientY <= r.bottom + GAP / 2 && e.clientX >= r.left - 40 && e.clientX <= r.right + 40) return fr;
    }
    return null;
  }

  onHover(e) {
    if (this.drag || !this.doc) return;
    if (this.tool === 'edittext') {
      const t = e.target.closest('.tl');
      for (const el of $$('.tl.hot', this.pagesEl)) if (el !== t) el.classList.remove('hot');
      t?.classList.add('hot');
    }
  }

  onPointerDown(e) {
    if (!this.doc || e.button === 1) return this.startPan(e);
    if (e.button !== 0) return;
    if (e.target.closest('.ff')) return; // form inputs work normally
    if (this.editing && e.target.closest(`[data-id="${this.editing}"] .obj-c`)) return; // typing / caret placement
    if (this.tool === 'hand' || this.spaceDown) return this.startPan(e);
    const f = this.frameAt(e);
    if (!f) {
      if (this.tool === 'select') this.select([]);
      return;
    }
    const p = f._page;
    const pt = this.pointFor(e, f);
    this.current = this.doc.pageIndex(p.id);
    this.updateZoomUi();

    if (this.tool === 'select') {
      // links
      const lk = e.target.closest('.lk');
      const hit = e.target.closest('.pg-inner [data-id]');
      const handle = e.target.closest('[data-h]');
      if (handle) return this.startResize(e, f, p, handle.dataset.h);
      if (hit && !hit.closest('.pg-forms')) {
        const id = hit.dataset.id;
        if (e.shiftKey || e.ctrlKey) this.select(this.sel.includes(id) ? this.sel.filter((x) => x !== id) : [...this.sel.filter((x) => p.objects.some((o) => o.id === x)), id]);
        else if (!this.sel.includes(id)) this.select([id]);
        return this.startMove(e, f, p);
      }
      const inSel = e.target.closest('[data-sel]');
      if (inSel) return this.startMove(e, f, p);
      if (lk) return this.followLink(f, +lk.dataset.link);
      this.select([]);
      return;
    }
    if (this.tool === 'edittext') {
      e.preventDefault(); // keep focus on the text box that is about to open
      const tl = e.target.closest('.tl');
      if (tl) return this.pickLines(e, f, p, +tl.dataset.line);
      const hit = e.target.closest('.pg-inner [data-id]');
      if (hit) {
        const o = p.objects.find((x) => x.id === hit.dataset.id);
        if (o?.type === 'text') return this.startEditing(o.id);
      }
      if (!f._lines?.length && !pageOcr(this.doc, p)) toast('No text here — this page may be a scan. Recognize its text to edit it.', { ms: 7000, action: { label: 'Recognize text', run: () => this.hooks.recognize?.([p.id]) } });
      return;
    }
    if (this.tool === 'text') {
      e.preventDefault();
      return this.addTextAt(p, pt);
    }
    if (this.tool === 'note') return this.addNote(p, pt);
    e.preventDefault();
    this.startCreate(e, f, p, pt);
  }

  startPan(e) {
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const l = this.stage.scrollLeft;
    const t = this.stage.scrollTop;
    this.stage.classList.add('panning');
    const move = (ev) => {
      this.stage.scrollLeft = l - (ev.clientX - sx);
      this.stage.scrollTop = t - (ev.clientY - sy);
    };
    const up = () => {
      this.stage.classList.remove('panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Generic drag helper with pointer capture. */
  track(e, onMove, onUp) {
    const id = e.pointerId;
    try {
      this.stage.setPointerCapture(id);
    } catch {
      /* not capturable */
    }
    this.drag = true;
    const move = (ev) => onMove(ev);
    const up = (ev) => {
      this.drag = false;
      this.stage.removeEventListener('pointermove', move);
      this.stage.removeEventListener('pointerup', up);
      this.stage.removeEventListener('pointercancel', up);
      try {
        this.stage.releasePointerCapture(id);
      } catch {
        /* ignore */
      }
      onUp(ev);
    };
    this.stage.addEventListener('pointermove', move);
    this.stage.addEventListener('pointerup', up);
    this.stage.addEventListener('pointercancel', up);
  }

  startMove(e, f, p) {
    const start = this.pointFor(e, f);
    const objs = p.objects.filter((o) => this.sel.includes(o.id));
    if (!objs.length) return;
    const orig = objs.map((o) => clone(o));
    let moved = false;
    this.track(e, (ev) => {
      const pt = this.pointFor(ev, f);
      let dx = pt.x - start.x;
      let dy = pt.y - start.y;
      if (!moved && Math.hypot(dx, dy) * this.zoom < 3) return;
      if (ev.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      moved = true;
      objs.forEach((o, i) => {
        Object.assign(o, clone(orig[i]));
        moveObject(o, dx, dy);
      });
      this.renderOverlay(p, true);
    }, () => {
      if (!moved) {
        const o = objs[0];
        if (objs.length === 1 && o.type === 'text' && this.sel.length === 1 && e.detail >= 2) this.startEditing(o.id);
        return;
      }
      const finals = objs.map((o) => clone(o));
      objs.forEach((o, i) => Object.assign(o, orig[i]));
      this.change('Move', () => objs.forEach((o, i) => Object.assign(o, finals[i])));
    });
  }

  startResize(e, f, p, which) {
    e.stopPropagation();
    const o = p.objects.find((x) => this.sel.includes(x.id));
    if (!o) return;
    const orig = clone(o);
    const b0 = objectBox(orig);
    const ratio = b0.w / Math.max(1, b0.h);
    let moved = false;
    this.track(e, (ev) => {
      const pt = this.pointFor(ev, f);
      moved = true;
      Object.assign(o, clone(orig));
      if (which === 'p1' || which === 'p2') {
        o[which === 'p1' ? 'x1' : 'x2'] = pt.x;
        o[which === 'p1' ? 'y1' : 'y2'] = pt.y;
      } else {
        let { x, y, w, h: hh } = b0;
        let x2 = x + w;
        let y2 = y + hh;
        if (which.includes('w')) x = Math.min(pt.x, x2 - 4);
        if (which.includes('e')) x2 = Math.max(pt.x, x + 4);
        if (which.includes('n')) y = Math.min(pt.y, y2 - 4);
        if (which.includes('s')) y2 = Math.max(pt.y, y + 4);
        w = x2 - x;
        hh = y2 - y;
        const keep = (o.type === 'image' || o.type === 'stamp' || o.type === 'text') !== ev.shiftKey;
        if (keep && which.length === 2) {
          if (w / hh > ratio) w = hh * ratio;
          else hh = w / ratio;
          if (which.includes('w')) x = x2 - w;
          if (which.includes('n')) y = y2 - hh;
        }
        if (o.type === 'text') {
          // Resizing text scales the font.
          const k = hh / b0.h;
          o.size = clamp(Math.round(orig.size * k * 10) / 10, 3, 400);
          o.x = x;
          o.y = y;
          o.w = orig.w * k;
          o.h = orig.h * k;
        } else resizeObject(o, b0, { x, y, w, h: hh });
      }
      this.renderOverlay(p, true);
    }, () => {
      if (!moved) return;
      const fin = clone(o);
      Object.assign(o, orig);
      this.change('Resize', () => Object.assign(o, fin));
    });
  }

  startCreate(e, f, p, start) {
    const tool = this.tool === 'shape' ? this.shape : this.tool;
    const st = this.styles[this.styleKey()] || {};
    let temp = null;
    const base = { id: uid() };
    if (tool === 'draw') temp = { ...base, type: 'ink', paths: [[[start.x, start.y]]], stroke: st.stroke, width: st.width, opacity: st.opacity };
    p.objects.push((temp ||= { ...base, type: '_draft', x: start.x, y: start.y, w: 0, h: 0 }));
    const lines = f._lines || [];
    const update = (pt, ev) => {
      const x0 = Math.min(start.x, pt.x);
      const y0 = Math.min(start.y, pt.y);
      const bw = Math.abs(pt.x - start.x);
      const bh = Math.abs(pt.y - start.y);
      switch (tool) {
        case 'draw': {
          const s = temp.paths[0];
          const last = s[s.length - 1];
          if (Math.hypot(pt.x - last[0], pt.y - last[1]) * this.zoom > 1.5) s.push([pt.x, pt.y]);
          break;
        }
        case 'rect':
        case 'ellipse': {
          let w = bw;
          let hh = bh;
          if (ev.shiftKey) w = hh = Math.max(w, hh);
          Object.assign(temp, { type: tool, x: pt.x < start.x ? start.x - w : start.x, y: pt.y < start.y ? start.y - hh : start.y, w, h: hh, stroke: st.stroke, fill: st.fill, width: st.width, opacity: st.opacity });
          break;
        }
        case 'line':
        case 'arrow': {
          let { x, y } = pt;
          if (ev.shiftKey) {
            const a = Math.round(Math.atan2(y - start.y, x - start.x) / (Math.PI / 4)) * (Math.PI / 4);
            const len = Math.hypot(x - start.x, y - start.y);
            x = start.x + Math.cos(a) * len;
            y = start.y + Math.sin(a) * len;
          }
          Object.assign(temp, { type: tool, x1: start.x, y1: start.y, x2: x, y2: y, stroke: st.stroke, width: st.width, opacity: st.opacity });
          break;
        }
        case 'whiteout':
          Object.assign(temp, { type: 'whiteout', x: x0, y: y0, w: bw, h: bh, fill: this.styles.whiteout.fill });
          break;
        case 'redact':
          Object.assign(temp, { type: 'redact', x: x0, y: y0, w: bw, h: bh });
          break;
        case 'link':
          Object.assign(temp, { type: 'link', x: x0, y: y0, w: bw, h: bh, url: '' });
          break;
        case 'crop':
          Object.assign(temp, { type: '_crop', x: x0, y: y0, w: bw, h: bh });
          p.crop = { x: x0, y: y0, w: bw, h: bh };
          break;
        case 'highlight':
        case 'underline':
        case 'strike': {
          const rects = markupRects(lines, { x: x0, y: y0, w: bw, h: bh }, start, pt);
          Object.assign(temp, { type: tool, rects: rects.length ? rects : tool === 'highlight' ? [{ x: x0, y: y0, w: bw, h: bh }] : [], color: st.color, opacity: st.opacity });
          break;
        }
        default:
          break;
      }
      this.renderOverlay(p, true);
    };
    const prevCrop = tool === 'crop' ? p.crop : null;
    this.track(e, (ev) => update(this.pointFor(ev, f), ev), () => {
      p.objects.splice(p.objects.indexOf(temp), 1);
      if (tool === 'crop') p.crop = prevCrop;
      const obj = { ...temp };
      delete obj.id;
      const box = obj.type === '_draft' ? { w: 0, h: 0 } : objectBox(obj);
      const tiny = (tool === 'line' || tool === 'arrow') ? Math.hypot(obj.x2 - obj.x1, obj.y2 - obj.y1) < 3 : tool === 'draw' ? false : box.w < 3 || box.h < 3;
      if (obj.type === '_draft' || (tiny && !['highlight', 'underline', 'strike'].includes(tool)) || (obj.rects && !obj.rects.length)) {
        this.renderOverlay(p, true);
        if (tool === 'crop') toast('Drag over the area of the page you want to keep');
        return;
      }
      if (tool === 'crop') {
        this.change('Crop page', () => (p.crop = { x: obj.x, y: obj.y, w: obj.w, h: obj.h }));
        toast('Page cropped. Apply to all pages or remove it in the panel on the right.');
        this.setTool('select');
        return;
      }
      if (tool === 'link') {
        this.askLinkTarget(obj).then((t) => {
          if (!t) return this.renderOverlay(p, true);
          const o = this.change('Add link', () => this.doc.addObject(p.id, { ...obj, ...t }));
          if (o) this.select([o.id]);
        });
        return;
      }
      if (tool === 'redact' && !store('redactInfo', false)) {
        save('redactInfo', true);
        toast('Redacted areas are removed for good when you save: the page becomes a picture there and the text under the box is deleted.', { ms: 7000 });
      }
      const o = this.change(labelFor(obj.type), () => this.doc.addObject(p.id, obj));
      if (o && ['rect', 'ellipse', 'line', 'arrow', 'whiteout'].includes(o.type)) this.select([o.id]);
    });
  }

  /** Asks where a link goes: a web address, an e-mail address or a page number. */
  async askLinkTarget(o = {}) {
    const cur = o.url ? o.url.replace(/^mailto:/i, '') : o.target ? String(this.doc.pageIndex(o.target) + 1) : '';
    const v = await ask({ title: o.id ? 'Change link' : 'Add link', label: 'Web address, e-mail address, or page number', placeholder: 'https://example.com  ·  name@example.com  ·  3', value: cur, ok: o.id ? 'Save' : 'Add link' });
    if (v === null || !v.trim()) return null;
    const t = parseLinkTarget(v, this.doc.pages.length);
    if (!t) {
      toast('Enter a web address (like example.com), an e-mail address, or a page number');
      return null;
    }
    return t.page ? { url: '', target: this.doc.pages[t.page - 1].id } : { url: t.url, target: null };
  }

  addTextAt(p, pt) {
    const st = this.styles.text;
    const orient = pageRotation(p);
    const o = this.change('Add text', () => this.doc.addObject(p.id, {
      type: 'text', x: pt.x, y: pt.y - st.size * 0.6, w: 4, h: st.size * LINE_HEIGHT, text: '', orient,
      font: st.font, size: st.size, color: st.color, bold: st.bold, italic: st.italic, underline: st.underline, align: st.align, bg: st.bg, opacity: st.opacity,
    }));
    if (!o) return;
    if (orient === 90 || orient === 270) [o.w, o.h] = [o.h, o.w];
    this.startEditing(o.id);
  }

  addNote(p, pt) {
    const o = this.change('Add comment', () => this.doc.addObject(p.id, {
      type: 'note', x: pt.x - 11, y: pt.y - 11, text: '', color: this.styles.note.color, author: session.settings.author || '', date: new Date().toISOString(),
    }));
    if (!o) return;
    this.setTool('select');
    this.select([o.id]);
    setTimeout(() => $('#prop-note', this.propsEl)?.focus(), 30);
  }

  /** Click a line to edit it; drag across several lines to edit them as one paragraph. */
  pickLines(e, f, p, first) {
    const lines = f._lines || [];
    const start = this.pointFor(e, f);
    let picked = [first];
    const mark = () => $$('.tl', f).forEach((el) => el.classList.toggle('hot', picked.includes(+el.dataset.line)));
    this.track(e, (ev) => {
      const pt = this.pointFor(ev, f);
      const y0 = Math.min(start.y, pt.y);
      const y1 = Math.max(start.y, pt.y);
      const a = lines[first];
      // Lines between the two points that overlap the first line's column.
      picked = lines.map((l, i) => i).filter((i) => {
        const l = lines[i];
        return l.y + l.h >= y0 && l.y <= y1 && l.x < a.x + a.w + a.size * 4 && l.x + l.w > a.x - a.size * 4;
      });
      if (!picked.includes(first)) picked.push(first);
      mark();
    }, () => {
      picked.sort((i, j) => lines[i].base - lines[j].base);
      if (picked.length > 1) this.editBlock(f, p, picked.map((i) => lines[i]));
      else this.editLine(f, p, lines[first]);
    });
  }

  /** Several lines edited as one multi-line text box (a paragraph). */
  editBlock(f, p, lines) {
    if (lines.some((l) => p.objects.some((o) => o.type === 'text' && o.cover && rectsOverlap(o.cover, l)))) {
      toast('Part of this paragraph was already edited — click it to change it');
      return;
    }
    const a = lines[0];
    const { bg, fg } = sampleColors($('.pg-canvas', f), p, a);
    const size = Math.round(Math.max(...lines.map((l) => l.size)) * 10) / 10;
    const lh = Math.max(1, (lines[lines.length - 1].base - a.base) / (lines.length - 1) / size);
    const baseOff = ((lh - (0.905 + 0.212)) / 2 + 0.905) * size;
    const x0 = Math.min(...lines.map((l) => l.x));
    const y0 = Math.min(...lines.map((l) => l.y));
    const x1 = Math.max(...lines.map((l) => l.x + l.w));
    const y1 = Math.max(...lines.map((l) => l.y + l.h));
    const o = this.change('Edit paragraph', () => this.doc.addObject(p.id, {
      type: 'text', x: x0, y: a.base - baseOff, w: x1 - x0, h: size * lh * lines.length, text: lines.map((l) => l.str).join('\n'), lh,
      font: guessFont(a), size, color: fg, bold: a.bold, italic: a.italic, underline: false, align: 'left', bg: null, opacity: 1,
      cover: { x: x0 - 1, y: y0 - 1, w: x1 - x0 + 2, h: y1 - y0 + 2, color: bg },
    }));
    if (o) this.startEditing(o.id, { selectAll: false });
  }

  /** "Edit text": cover the original line and put an editable copy on top. */
  editLine(f, p, line) {
    if (!line) return;
    const existing = p.objects.find((o) => o.type === 'text' && o.cover && rectsOverlap(o.cover, line));
    if (existing) return this.startEditing(existing.id);
    const { bg, fg } = sampleColors($('.pg-canvas', f), p, line);
    const font = guessFont(line);
    const size = Math.round(line.size * 10) / 10;
    // Line box top so the new baseline sits on the old one (Arial metrics, line-height 1.25).
    const baseOff = ((LINE_HEIGHT - (0.905 + 0.212)) / 2 + 0.905) * size;
    const o = this.change('Edit text', () => this.doc.addObject(p.id, {
      type: 'text', x: line.x, y: line.base - baseOff, w: line.w, h: size * LINE_HEIGHT, text: line.str,
      font, size, color: fg, bold: line.bold, italic: line.italic, underline: false, align: 'left', bg: null, opacity: 1,
      cover: { x: line.x - 1, y: line.y - 1, w: line.w + 2, h: line.h + 2, color: bg },
    }));
    if (o) this.startEditing(o.id, { selectAll: false });
  }

  startEditing(id, { selectAll = false } = {}) {
    const found = this.doc.findObject(id);
    if (!found || found.obj.type !== 'text') return;
    if (this.tool !== 'select' && this.tool !== 'text' && this.tool !== 'edittext') this.setTool('select');
    this.editing = id;
    this.select([id], { keepEditing: true });
    this.renderOverlay(found.page, true);
    const f = this.frames.get(found.page.id);
    const el = f && $(`.pg-objs [data-id="${id}"] .obj-c`, f);
    if (!el) return;
    el.contentEditable = 'plaintext-only';
    el.spellcheck = true;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    if (!selectAll) r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    this.measureText(found.obj, el);
    el.oninput = () => {
      const text = el.innerText.replace(/\r/g, '').replace(/\n$/, '');
      this.change('Type', () => {
        const cur = this.doc.findObject(id)?.obj;
        if (!cur) return;
        cur.text = text;
        this.measureText(cur, el);
      }, { merge: `type:${id}` });
    };
    el.onkeydown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.stopEditing();
      }
    };
    el.onblur = () => setTimeout(() => {
      if (this.editing === id && document.activeElement !== el) this.stopEditing();
    }, 0);
  }

  /** Sets a text object's box from its rendered content. */
  measureText(o, el) {
    const R = o.orient || 0;
    const w = Math.max(4, el.scrollWidth);
    const hh = Math.max((o.size || 12) * LINE_HEIGHT, el.scrollHeight);
    const cw = Math.max(w, o.cover && !o.text ? 4 : 0);
    const [bw, bh] = R === 90 || R === 270 ? [hh, cw] : [cw, hh];
    // Keep the top-left (as shown) where it was.
    if (R === 90) o.x += o.w - bw;
    if (R === 180) {
      o.x += o.w - bw;
      o.y += o.h - bh;
    }
    if (R === 270) o.y += o.h - bh;
    o.w = bw;
    o.h = bh;
    const wrap = el.parentElement;
    positionObj(wrap, o);
  }

  stopEditing() {
    const id = this.editing;
    if (!id) return;
    this.editing = null;
    this.doc.seal();
    const found = this.doc.findObject(id);
    if (found && !found.obj.text.trim() && !found.obj.cover) {
      // An empty new text box is simply dropped (part of the same undo step).
      found.page.objects = found.page.objects.filter((o) => o.id !== id);
      this.sel = this.sel.filter((x) => x !== id);
    }
    window.getSelection()?.removeAllRanges();
    this.refreshOverlays(true);
    this.refreshProps();
  }

  onDblClick(e) {
    if (this.tool !== 'select') return;
    const hit = e.target.closest('.pg-objs [data-id]');
    if (!hit) return;
    const found = this.doc.findObject(hit.dataset.id);
    if (found?.obj.type === 'text') this.startEditing(found.obj.id);
    if (found?.obj.type === 'note') setTimeout(() => $('#prop-note', this.propsEl)?.focus(), 30);
  }

  onContextMenu(e) {
    e.preventDefault();
    if (!this.doc) return;
    const f = this.frameAt(e);
    if (!f) return;
    const p = f._page;
    const hit = e.target.closest('.pg-inner [data-id]');
    if (hit && !this.sel.includes(hit.dataset.id)) this.select([hit.dataset.id]);
    const items = [];
    if (this.sel.length) {
      items.push(
        { label: 'Copy', icon: 'copy', sub: 'Ctrl+C', run: () => this.copySel() },
        { label: 'Duplicate', icon: 'duplicate', sub: 'Ctrl+D', run: () => this.duplicateSel() },
        { label: 'Bring to front', icon: 'layerUp', run: () => this.orderSel(1) },
        { label: 'Send to back', icon: 'layerDown', run: () => this.orderSel(-1) },
        'sep',
        { label: 'Delete', icon: 'trash', sub: 'Del', danger: true, run: () => this.deleteSel() },
      );
    } else {
      const at = this.pointFor(e, f);
      items.push(
        { label: 'Paste', icon: 'copy', sub: 'Ctrl+V', disabled: !this.clipboard, run: () => this.paste(p, at) },
        'sep',
        { label: 'Rotate page right', icon: 'rotate', run: () => this.change('Rotate page', () => this.doc.rotatePages([p.id], 90)) },
        { label: 'Rotate page left', icon: 'rotateLeft', run: () => this.change('Rotate page', () => this.doc.rotatePages([p.id], -90)) },
        { label: 'Insert blank page after', icon: 'blank', run: () => this.insertBlank(this.doc.pageIndex(p.id) + 1) },
        { label: 'Duplicate page', icon: 'duplicate', run: () => this.change('Duplicate page', () => this.doc.duplicatePages([p.id])) },
        { label: 'Delete page', icon: 'trash', danger: true, run: () => this.deletePages([p.id]) },
      );
    }
    showMenu({ x: e.clientX, y: e.clientY }, items);
  }

  async followLink(f, i) {
    const l = f._linkData?.[i];
    if (!l) return;
    if (l.url) {
      const r = await api.openDocLink(l.url);
      if (r === 'blocked') toast('This link type is blocked for your safety');
      return;
    }
    const src = this.doc.sources.get(f._page.src);
    const idx = await destIndex(src.pdf, l.dest);
    if (idx === null) return;
    const target = this.doc.pages.findIndex((pg) => pg.src === f._page.src && pg.index === idx);
    if (target >= 0) this.goTo(target);
    else toast('That page is no longer in the document');
  }

  // ---------------------------------------------------------------- selection actions
  deleteSel() {
    if (!this.sel.length) return;
    const ids = this.sel.slice();
    this.editing = null;
    this.change(ids.length > 1 ? 'Delete objects' : 'Delete', () => this.doc.removeObjects(ids));
    this.select([]);
  }

  duplicateSel() {
    const found = this.selected();
    if (!found.length) return;
    const p = found[0].page;
    const copies = this.change('Duplicate', () => found.filter((x) => x.page === p).map(({ obj }) => {
      const c = clone(obj);
      delete c.id;
      moveObject(c, 10, 10);
      if (c.cover) delete c.cover;
      return this.doc.addObject(p.id, c);
    }));
    if (copies) this.select(copies.map((c) => c.id));
  }

  orderSel(dir) {
    const found = this.selected();
    if (!found.length) return;
    const p = found[0].page;
    this.change(dir > 0 ? 'Bring to front' : 'Send to back', () => {
      const ids = new Set(this.sel);
      const picked = p.objects.filter((o) => ids.has(o.id));
      const rest = p.objects.filter((o) => !ids.has(o.id));
      p.objects = dir > 0 ? [...rest, ...picked] : [...picked, ...rest];
    });
  }

  nudge(dx, dy) {
    const found = this.selected();
    if (!found.length) return;
    this.change('Move', () => found.forEach(({ obj }) => moveObject(obj, dx, dy)), { merge: 'nudge' });
  }

  copySel() {
    const found = this.selected();
    if (!found.length) return false;
    this.clipboard = found.map(({ obj }) => {
      const c = clone(obj);
      delete c.cover;
      return c;
    });
    toast(found.length > 1 ? `${found.length} objects copied` : 'Copied');
    return true;
  }

  paste(p = this.page, at = null) {
    if (!this.clipboard?.length || !p) return;
    const b0 = objectBox(this.clipboard[0]);
    const dx = at ? at.x - b0.x : 12;
    const dy = at ? at.y - b0.y : 12;
    const made = this.change('Paste', () => this.clipboard.map((c) => {
      const o = clone(c);
      delete o.id;
      moveObject(o, dx, dy);
      return this.doc.addObject(p.id, o);
    }));
    if (made) {
      this.clipboard.forEach((c) => moveObject(c, 12, 12));
      this.select(made.map((o) => o.id));
    }
  }

  /** Applies a style change to the selection (and remembers it for the tool). */
  applyStyle(patch) {
    const found = this.selected();
    if (found.length) {
      this.change('Change style', () => found.forEach(({ obj }) => {
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'color' && ['rect', 'ellipse', 'line', 'arrow', 'ink'].includes(obj.type)) obj.stroke = v;
          else obj[k] = v;
        }
        if (obj.type === 'text') {
          const f = this.frames.get(this.doc.findObject(obj.id).page.id);
          const el = f && $(`.pg-objs [data-id="${obj.id}"] .obj-c`, f);
          if (el) {
            applyTextStyle(el, obj);
            this.measureText(obj, el);
          }
        }
      }), { merge: `style:${Object.keys(patch).join()}:${this.sel.join()}` });
      const key = this.styleKey(found[0].obj);
      if (key) this.setStyle(key, mapStyle(found[0].obj.type, patch));
    } else {
      const key = this.styleKey();
      if (key) this.setStyle(key, patch);
      this.refreshProps();
    }
  }

  // ---------------------------------------------------------------- inserting
  centerOf(p) {
    const f = this.frames.get(p.id);
    const r = this.stage.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    const cx = clamp((r.left + r.width / 2 - fr.left) / this.zoom, 0, displaySize(p).w);
    const cy = clamp((r.top + r.height / 2 - fr.top) / this.zoom, 0, displaySize(p).h);
    return displayToNative(p, cx, cy);
  }

  async insertImage(file = null) {
    const p = this.page;
    if (!p) return;
    let bytes;
    let type;
    if (file) {
      ({ bytes, type } = file);
    } else {
      const [r] = await api.pick({ kinds: 'image', title: 'Insert a picture', remember: false });
      if (!r) return;
      if (r.error) return toast(`Couldn't open ${r.name}: ${r.error}`);
      ({ bytes, type } = r);
    }
    const asset = await addImageAsset(this.doc, bytes, type);
    this.placeAsset(asset, p, { maxFrac: 0.5, label: 'Insert picture' });
  }

  placeAsset(asset, p, { maxFrac = 0.5, label = 'Insert picture', maxW = null } = {}) {
    const a = this.doc.assets.get(asset);
    const ds = displaySize(p);
    const R = pageRotation(p);
    const k = Math.min((maxW || ds.w * maxFrac) / a.w, (ds.h * maxFrac) / a.h, 1);
    let w = a.w * k;
    let hh = a.h * k;
    if (R === 90 || R === 270) [w, hh] = [hh, w];
    const c = this.centerOf(p);
    const o = this.change(label, () => this.doc.addObject(p.id, { type: 'image', asset, x: c.x - w / 2, y: c.y - hh / 2, w, h: hh, orient: R, opacity: 1 }));
    if (o) {
      this.setTool('select');
      this.select([o.id]);
    }
    return o;
  }

  async placeSignature(dataUrl) {
    const p = this.page;
    if (!p) return;
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0));
    const asset = await addImageAsset(this.doc, bytes, 'png');
    this.placeAsset(asset, p, { maxFrac: 0.35, maxW: 180, label: 'Sign' });
  }

  placeStamp(s) {
    const p = this.page;
    if (!p) return;
    const R = pageRotation(p);
    let w = Math.max(110, s.text.length * 11 + 36);
    let hh = s.sub ? 46 : 38;
    if (R === 90 || R === 270) [w, hh] = [hh, w];
    const c = this.centerOf(p);
    const o = this.change('Stamp', () => this.doc.addObject(p.id, { type: 'stamp', text: s.text, sub: s.sub || '', color: s.color, x: c.x - w / 2, y: c.y - hh / 2, w, h: hh, orient: R, opacity: 1 }));
    if (o) {
      this.setTool('select');
      this.select([o.id]);
    }
  }

  async pasteFromClipboard(e) {
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find((it) => it.type.startsWith('image/'));
    if (img) {
      e.preventDefault();
      const blob = img.getAsFile();
      const isJpeg = blob.type === 'image/jpeg';
      const bytes = isJpeg ? new Uint8Array(await blob.arrayBuffer()) : await imageToPng(blob);
      return this.insertImage({ bytes, type: isJpeg ? 'jpg' : 'png' });
    }
    const text = e.clipboardData?.getData('text/plain');
    if (this.clipboard) {
      e.preventDefault();
      return this.paste();
    }
    if (text && this.page) {
      e.preventDefault();
      const p = this.page;
      const c = this.centerOf(p);
      const st = this.styles.text;
      const o = this.change('Paste text', () => this.doc.addObject(p.id, {
        type: 'text', x: c.x, y: c.y, w: 10, h: st.size * LINE_HEIGHT, text: text.slice(0, 20000), orient: pageRotation(p),
        font: st.font, size: st.size, color: st.color, bold: st.bold, italic: st.italic, underline: st.underline, align: st.align, bg: st.bg, opacity: 1,
      }));
      if (o) requestAnimationFrame(() => this.startEditing(o.id));
    }
  }

  insertBlank(at) {
    const ref = this.doc.pages[Math.max(0, at - 1)] || this.doc.pages[0];
    const ds = ref ? displaySize(ref) : { w: 595.28, h: 841.89 };
    this.change('Insert blank page', () => this.doc.insertPages([DocModel.blankPage(ds.w, ds.h)], at));
    this.goTo(at);
  }

  async deletePages(ids) {
    if (ids.length >= this.doc.pages.length) return toast("A document needs at least one page");
    this.change(ids.length > 1 ? `Delete ${ids.length} pages` : 'Delete page', () => this.doc.deletePages(ids));
    toast(ids.length > 1 ? `${ids.length} pages deleted` : 'Page deleted', { action: { label: 'Undo', run: () => this.doc.undo() } });
  }

  // ---------------------------------------------------------------- find
  toggleFind(on = !this.find.open) {
    this.find.open = on;
    const bar = $('#ed-findbar', this.root);
    bar.hidden = !on;
    if (on) {
      const fi = $('#find-input', this.root);
      const sel = window.getSelection()?.toString();
      if (sel && sel.length < 80) fi.value = sel;
      fi.focus();
      fi.select();
      if (fi.value) this.runFind(fi.value);
    } else {
      this.find.hits = [];
      this.paintHits();
      this.stage.focus();
    }
  }

  async runFind(q) {
    this.find.q = q;
    this.find.hits = [];
    this.find.at = -1;
    const count = $('#find-count', this.root);
    if (!q.trim()) {
      count.textContent = '';
      return this.paintHits();
    }
    count.textContent = 'Searching…';
    const needle = q.toLocaleLowerCase();
    const hits = [];
    for (const p of this.doc.pages) {
      if (this.find.q !== q) return;
      for (const r of ocrHits(this.doc, p, needle)) hits.push({ page: p.id, ...r });
      const lines = p.src ? await pageText(this.doc.sources.get(p.src), p.index).catch(() => []) : [];
      for (const l of lines) {
        const hay = l.str.toLocaleLowerCase();
        let i = hay.indexOf(needle);
        while (i >= 0) {
          const cw = l.w / Math.max(1, l.str.length);
          hits.push({ page: p.id, x: l.x + cw * i, y: l.y, w: cw * needle.length, h: l.h });
          i = hay.indexOf(needle, i + needle.length);
        }
      }
      for (const o of p.objects) if (o.type === 'text' && o.text.toLocaleLowerCase().includes(needle)) hits.push({ page: p.id, ...objectBox(o) });
    }
    if (this.find.q !== q) return;
    this.find.hits = hits;
    count.textContent = hits.length ? `${hits.length} found` : 'No matches';
    this.paintHits();
    if (hits.length) {
      const startPage = this.page?.id;
      const first = hits.findIndex((x) => this.doc.pageIndex(x.page) >= this.doc.pageIndex(startPage));
      this.findStep(1, first >= 0 ? first : 0);
    }
  }

  findStep(dir, abs = null) {
    const hits = this.find.hits;
    if (!hits.length) return;
    this.find.at = abs !== null ? abs : (this.find.at + dir + hits.length) % hits.length;
    const hit = hits[this.find.at];
    $('#find-count', this.root).textContent = `${this.find.at + 1} of ${hits.length}`;
    this.paintHits();
    const p = this.doc.page(hit.page);
    this.current = this.doc.pageIndex(hit.page);
    this.reveal(p, hit.x, hit.y);
    this.updateZoomUi();
  }

  paintHits() {
    for (const f of this.frames.values()) $('.pg-hits', f).innerHTML = '';
    this.find.hits.forEach((hit, i) => {
      const f = this.frames.get(hit.page);
      if (f) $('.pg-hits', f).insertAdjacentHTML('beforeend', `<div class="hit${i === this.find.at ? ' on' : ''}" style="left:${hit.x}px;top:${hit.y}px;width:${hit.w}px;height:${hit.h}px"></div>`);
    });
  }

  async markAllHits(kind) {
    const hits = this.find.hits;
    if (!hits.length) return;
    if (kind === 'redact') {
      const ok = await confirmBox({ title: `Redact ${hits.length} matches?`, message: `Every place “${this.find.q}” appears will be blacked out. When you save, the text under the boxes is removed from the file for good.`, ok: 'Mark for redaction', danger: true });
      if (!ok) return;
    }
    this.change(kind === 'redact' ? 'Redact matches' : 'Highlight matches', () => {
      const byPage = new Map();
      for (const hit of hits) {
        if (!byPage.has(hit.page)) byPage.set(hit.page, []);
        byPage.get(hit.page).push(hit);
      }
      for (const [pid, list] of byPage) {
        if (kind === 'redact') for (const r of list) this.doc.addObject(pid, { type: 'redact', x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 });
        else this.doc.addObject(pid, { type: 'highlight', rects: list.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h })), color: this.styles.highlight.color, opacity: this.styles.highlight.opacity });
      }
    });
    toast(kind === 'redact' ? `${hits.length} areas marked for redaction` : `${hits.length} matches highlighted`);
  }

  // ---------------------------------------------------------------- left panel
  renderLeftSoon = debounce(() => this.renderLeft(), 250);

  renderLeft() {
    if (!this.doc) return;
    for (const b of $$('[data-tab]', this.root)) b.setAttribute('aria-pressed', String(b.dataset.tab === this.leftTab));
    if (this.leftTab === 'pages') this.renderThumbs();
    else if (this.leftTab === 'outline') this.renderOutline();
    else this.renderComments();
  }

  renderThumbs() {
    const body = this.leftBody;
    const doc = this.doc;
    let list = $('.thumbs', body);
    if (!list) {
      body.innerHTML = '<div class="thumbs" role="listbox" aria-label="Pages"></div>';
      list = $('.thumbs', body);
      this.thumbObs?.disconnect();
      this.thumbObs = new IntersectionObserver((entries) => {
        for (const en of entries) if (en.isIntersecting) this.loadThumb(en.target);
      }, { root: body, rootMargin: '400px 0px' });
      list.addEventListener('click', (e) => {
        const t = e.target.closest('.th');
        if (t) this.goTo(this.doc.pageIndex(t.dataset.id));
      });
      list.addEventListener('contextmenu', (e) => {
        const t = e.target.closest('.th');
        if (!t) return;
        e.preventDefault();
        const id = t.dataset.id;
        const i = this.doc.pageIndex(id);
        showMenu({ x: e.clientX, y: e.clientY }, [
          { label: 'Rotate right', icon: 'rotate', run: () => this.change('Rotate page', () => this.doc.rotatePages([id], 90)) },
          { label: 'Rotate left', icon: 'rotateLeft', run: () => this.change('Rotate page', () => this.doc.rotatePages([id], -90)) },
          { label: 'Duplicate', icon: 'duplicate', run: () => this.change('Duplicate page', () => this.doc.duplicatePages([id])) },
          { label: 'Insert blank page after', icon: 'blank', run: () => this.insertBlank(i + 1) },
          { label: 'Move up', icon: 'up', disabled: i === 0, run: () => this.change('Move page', () => this.doc.movePages([id], i - 1)) },
          { label: 'Move down', icon: 'down', disabled: i === this.doc.pages.length - 1, run: () => this.change('Move page', () => this.doc.movePages([id], i + 2)) },
          'sep',
          { label: 'Delete', icon: 'trash', danger: true, run: () => this.deletePages([id]) },
        ]);
      });
      enableDragReorder(list, '.th', (ids, to) => this.change('Move page', () => this.doc.movePages(ids, to)));
    }
    const ids = doc.pages.map((p) => p.id);
    const existing = new Map($$('.th', list).map((el) => [el.dataset.id, el]));
    list.innerHTML = '';
    doc.pages.forEach((p, i) => {
      let el = existing.get(p.id);
      const ds = displaySize(p);
      if (!el) {
        el = h(`<button class="th" data-id="${p.id}" draggable="true"><span class="th-img"><img alt="" draggable="false"></span><span class="th-n"></span></button>`);
        this.thumbObs.observe(el);
      }
      $('.th-img', el).style.aspectRatio = `${ds.w} / ${ds.h}`;
      $('.th-n', el).textContent = `${i + 1}`;
      el.classList.toggle('on', i === this.current);
      el._page = p;
      list.appendChild(el);
      if (el._loaded) this.loadThumb(el);
    });
    void ids;
  }

  async loadThumb(el) {
    const p = el._page;
    if (!p || !this.doc) return;
    el._loaded = true;
    const url = await thumbUrl(this.doc, p, 150);
    const img = $('img', el);
    if (url && img.src !== url) img.src = url;
  }

  markCurrentThumb() {
    const list = $('.thumbs', this.leftBody);
    if (!list) return;
    for (const el of $$('.th', list)) el.classList.toggle('on', el.dataset.id === this.page?.id);
    $('.th.on', list)?.scrollIntoView({ block: 'nearest' });
  }

  bookmarks() {
    if (this.doc.bookmarks) return this.doc.bookmarks;
    // Original outline, page numbers resolved to page ids.
    const base = this.doc.baseSrc;
    const map = (list) => list.map((it) => ({ title: it.title, pageId: this.doc.pages.find((p) => p.src === base && p.index === it.index)?.id || null, children: map(it.children || []) }));
    return map(this.doc.originalOutline || []);
  }

  renderOutline() {
    const items = this.bookmarks();
    const editable = () => clone(this.bookmarks());
    const rows = [];
    const walk = (list, depth, path) => list.forEach((it, i) => {
      rows.push({ it, depth, path: [...path, i] });
      walk(it.children || [], depth + 1, [...path, i]);
    });
    walk(items, 0, []);
    this.leftBody.innerHTML = `<div class="ol-head"><b>Bookmarks</b><button class="btn-ghost btn-sm" id="ol-add" title="Bookmark the current page">${icon('plus', 15)}Add</button></div>
      <div class="ol">${rows.length ? rows.map((r, k) => `<button class="ol-row${r.it.pageId ? '' : ' dead'}" data-k="${k}" style="padding-left:${10 + r.depth * 14}px">${icon('bookmark', 14)}<span>${esc(r.it.title)}</span></button>`).join('') : '<p class="muted small pad">No bookmarks yet. Bookmarks make long documents easy to navigate.</p>'}</div>`;
    const at = (list, path) => path.slice(0, -1).reduce((l, i) => l[i].children, list);
    $('#ol-add', this.leftBody).onclick = async () => {
      const title = await ask({ title: 'Add bookmark', label: `Bookmark for page ${this.current + 1}`, value: `Page ${this.current + 1}`, ok: 'Add' });
      if (!title) return;
      const list = editable();
      list.push({ title, pageId: this.page.id, children: [] });
      this.change('Add bookmark', () => (this.doc.bookmarks = list));
      this.renderOutline();
    };
    for (const b of $$('.ol-row', this.leftBody)) {
      const r = rows[+b.dataset.k];
      b.onclick = () => {
        const i = this.doc.pageIndex(r.it.pageId);
        if (i >= 0) this.goTo(i);
      };
      b.oncontextmenu = (e) => {
        e.preventDefault();
        showMenu({ x: e.clientX, y: e.clientY }, [
          { label: 'Rename', icon: 'pencil', run: async () => {
            const t = await ask({ title: 'Rename bookmark', label: 'Title', value: r.it.title });
            if (!t) return;
            const list = editable();
            at(list, r.path)[r.path[r.path.length - 1]].title = t;
            this.change('Rename bookmark', () => (this.doc.bookmarks = list));
            this.renderOutline();
          } },
          { label: 'Point to current page', icon: 'bookmark', run: () => {
            const list = editable();
            at(list, r.path)[r.path[r.path.length - 1]].pageId = this.page.id;
            this.change('Move bookmark', () => (this.doc.bookmarks = list));
            this.renderOutline();
          } },
          'sep',
          { label: 'Delete', icon: 'trash', danger: true, run: () => {
            const list = editable();
            at(list, r.path).splice(r.path[r.path.length - 1], 1);
            this.change('Delete bookmark', () => (this.doc.bookmarks = list));
            this.renderOutline();
          } },
        ]);
      };
    }
  }

  renderComments() {
    const notes = [];
    this.doc.pages.forEach((p, i) => p.objects.forEach((o) => {
      if (['note', 'highlight', 'underline', 'strike', 'text', 'stamp'].includes(o.type)) notes.push({ p, i, o });
    }));
    const label = (o) => (o.type === 'note' ? o.text || 'Empty comment' : o.type === 'text' ? o.text : o.type === 'stamp' ? o.text : labelFor(o.type));
    this.leftBody.innerHTML = `<div class="ol-head"><b>Comments &amp; markup</b><span class="muted small">${notes.length}</span></div>
      <div class="ol">${notes.length ? notes.map((n, k) => `<button class="cm-row" data-k="${k}"><span class="cm-dot" style="background:${esc(n.o.color || n.o.stroke || '#888')}"></span><span class="cm-t"><b>${esc(label(n.o)).slice(0, 140)}</b><small>Page ${n.i + 1} · ${esc(labelFor(n.o.type))}${n.o.author ? ` · ${esc(n.o.author)}` : ''}</small></span></button>`).join('') : '<p class="muted small pad">Comments, highlights and other markup you add show up here.</p>'}</div>`;
    for (const b of $$('.cm-row', this.leftBody)) {
      b.onclick = () => {
        const n = notes[+b.dataset.k];
        this.setTool('select');
        this.current = n.i;
        const bx = objectBox(n.o);
        this.reveal(n.p, bx.x, bx.y);
        this.select([n.o.id]);
      };
    }
  }

  // ---------------------------------------------------------------- properties
  refreshPropsSoon = debounce(() => this.refreshProps(), 120);

  refreshProps() {
    this.hooks.propsChanged();
  }
}

// ======================================================================= helpers
export function pageTransform(p, z) {
  const r = pageRotation(p);
  if (r === 90) return `translate(${p.h * z}px,0) rotate(90deg) scale(${z})`;
  if (r === 180) return `translate(${p.w * z}px,${p.h * z}px) rotate(180deg) scale(${z})`;
  if (r === 270) return `translate(0,${p.w * z}px) rotate(270deg) scale(${z})`;
  return `scale(${z})`;
}

function inPages(ranges, i, total) {
  if (!ranges || ranges === 'all') return true;
  const m = String(ranges);
  const out = new Set();
  for (const part of m.split(/[,;]+/)) {
    const t = part.trim();
    const r = /^(\d*)\s*-\s*(\d*)$/.exec(t);
    if (/^\d+$/.test(t)) out.add(+t - 1);
    else if (r) for (let k = r[1] ? +r[1] : 1; k <= (r[2] ? +r[2] : total); k++) out.add(k - 1);
    else if (t === 'odd' && i % 2 === 0) return true;
    else if (t === 'even' && i % 2 === 1) return true;
  }
  return out.has(i);
}

function fill(t, v) {
  return String(t).replace(/\{page\}/gi, v.n).replace(/\{pages\}/gi, v.total).replace(/\{date\}/gi, v.date).replace(/\{title\}/gi, v.title || v.file).replace(/\{file\}/gi, v.file);
}

export function labelFor(type) {
  return {
    text: 'Text', highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough', ink: 'Drawing', rect: 'Rectangle', ellipse: 'Ellipse',
    line: 'Line', arrow: 'Arrow', image: 'Picture', stamp: 'Stamp', note: 'Comment', whiteout: 'Whiteout', redact: 'Redaction', link: 'Link',
  }[type] || 'Object';
}

function mapStyle(type, patch) {
  if (['rect', 'ellipse', 'line', 'arrow', 'ink'].includes(type) && patch.color) {
    const { color, ...rest } = patch;
    return { ...rest, stroke: color };
  }
  return patch;
}

function svgFor(o) {
  const op = o.opacity ?? 1;
  const id = `data-id="${o.id}"`;
  const n = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
  switch (o.type) {
    case 'rect':
      return `<rect ${id} class="hitbox" x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}" fill="${o.fill || 'none'}" stroke="${o.stroke || 'none'}" stroke-width="${o.width ?? 2}" opacity="${op}"/>`;
    case 'ellipse':
      return `<ellipse ${id} class="hitbox" cx="${n(o.x + o.w / 2)}" cy="${n(o.y + o.h / 2)}" rx="${n(Math.abs(o.w / 2))}" ry="${n(Math.abs(o.h / 2))}" fill="${o.fill || 'none'}" stroke="${o.stroke || 'none'}" stroke-width="${o.width ?? 2}" opacity="${op}"/>`;
    case 'whiteout':
      return `<rect ${id} class="hitbox" x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}" fill="${o.fill || '#fff'}"/>`;
    case 'link':
      return `<rect ${id} class="hitbox link" x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}"/>`;
    case 'redact':
      return `<rect ${id} class="hitbox redact" x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}" fill="url(#rd)"/>`;
    case 'line':
    case 'arrow': {
      let end = [o.x2, o.y2];
      let head = '';
      if (o.type === 'arrow') {
        const a = arrowHead(o);
        end = a.lineEnd;
        head = `<polygon points="${a.tip.map(n)} ${a.p1.map(n)} ${a.p2.map(n)}" fill="${o.stroke}"/>`;
      }
      return `<g ${id} opacity="${op}"><line x1="${n(o.x1)}" y1="${n(o.y1)}" x2="${n(end[0])}" y2="${n(end[1])}" stroke="${o.stroke}" stroke-width="${o.width ?? 2}" stroke-linecap="round"/>${head}<line class="hitline" x1="${n(o.x1)}" y1="${n(o.y1)}" x2="${n(o.x2)}" y2="${n(o.y2)}" stroke-width="${Math.max(10, (o.width ?? 2) + 8)}"/></g>`;
    }
    case 'ink':
      return `<g ${id} opacity="${op}">${o.paths.map((s) => `<path d="${inkPath(s)}" fill="none" stroke="${o.stroke}" stroke-width="${o.width ?? 2}" stroke-linecap="round" stroke-linejoin="round"/><path class="hitline" d="${inkPath(s)}" fill="none" stroke-width="${Math.max(10, (o.width ?? 2) + 8)}"/>`).join('')}</g>`;
    case 'highlight':
      return `<g ${id} class="hl" opacity="${o.opacity ?? 0.45}">${o.rects.map((r) => `<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}" fill="${o.color}"/>`).join('')}</g>`;
    case 'underline':
    case 'strike':
      return `<g ${id} opacity="${op}">${o.rects.map((r) => {
        const t = Math.max(0.8, r.h * 0.07);
        const y = o.type === 'underline' ? r.y + r.h - t : r.y + r.h * 0.55 - t / 2;
        return `<rect x="${n(r.x)}" y="${n(y)}" width="${n(r.w)}" height="${n(t)}" fill="${o.color}"/><rect class="hitbox ghost" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}"/>`;
      }).join('')}</g>`;
    case 'text':
      return o.cover ? `<rect x="${n(o.cover.x)}" y="${n(o.cover.y)}" width="${n(o.cover.w)}" height="${n(o.cover.h)}" fill="${o.cover.color || '#fff'}"/>` : '';
    case '_draft':
    case '_crop':
      return `<rect class="draft" x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}"/>`;
    default:
      return '';
  }
}

function contentBox(o) {
  const R = o.orient || 0;
  const swap = R === 90 || R === 270;
  return { cw: swap ? o.h : o.w, ch: swap ? o.w : o.h, R };
}

function positionObj(el, o) {
  const { cw, ch, R } = contentBox(o);
  Object.assign(el.style, { left: `${o.x}px`, top: `${o.y}px`, width: `${o.w}px`, height: `${o.h}px` });
  const c = el.firstElementChild;
  if (c) {
    c.style.left = `${(o.w - cw) / 2}px`;
    c.style.top = `${(o.h - ch) / 2}px`;
    if (o.type !== 'text') {
      c.style.width = `${cw}px`;
      c.style.height = `${ch}px`;
    } else {
      c.style.minWidth = `${cw}px`;
      c.style.minHeight = `${ch}px`;
    }
    c.style.transform = R ? `rotate(${-R}deg)` : '';
  }
}

function textCss(o) {
  return `font-family:${fontCss(o.font)};font-size:${o.size || 12}px;line-height:${o.lh || LINE_HEIGHT};color:${o.color || '#000'};font-weight:${o.bold ? 700 : 400};font-style:${o.italic ? 'italic' : 'normal'};text-decoration:${o.underline ? 'underline' : 'none'};text-align:${o.align || 'left'};background:${o.bg || 'transparent'};opacity:${o.opacity ?? 1}`;
}

function applyTextStyle(el, o) {
  el.style.cssText += `;${textCss(o)}`;
}

function htmlFor(o, doc) {
  const { cw, ch, R } = contentBox(o);
  const wrap = (cls, inner, cstyle = '') => `<div class="obj ${cls}" data-id="${o.id}" style="left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px"><div class="obj-c" style="left:${(o.w - cw) / 2}px;top:${(o.h - ch) / 2}px;${o.type === 'text' ? `min-width:${cw}px;min-height:${ch}px` : `width:${cw}px;height:${ch}px`};${R ? `transform:rotate(${-R}deg);` : ''}${esc(cstyle)}">${inner}</div></div>`;
  switch (o.type) {
    case 'text':
      return wrap('obj-text', esc(o.text), textCss(o));
    case 'image': {
      const a = doc.assets.get(o.asset);
      return wrap('obj-img', a ? `<img src="${a.url}" alt="" draggable="false" style="opacity:${o.opacity ?? 1}">` : '');
    }
    case 'stamp': {
      const bw = Math.max(1.5, Math.min(ch * 0.06, 3));
      return wrap('obj-stamp', `<b style="font-size:${(o.sub ? 0.42 : 0.52) * ch}px">${esc(o.text)}</b>${o.sub ? `<small style="font-size:${ch * 0.2}px">${esc(o.sub)}</small>` : ''}`, `color:${o.color};border:${bw}px solid ${o.color};opacity:${o.opacity ?? 1}`);
    }
    case 'note':
      return `<div class="obj obj-note" data-id="${o.id}" style="left:${o.x}px;top:${o.y}px;width:22px;height:22px;background:${esc(o.color || '#f5c400')}" title="${esc(o.text || 'Comment')}">${icon('note', 14)}</div>`;
    default:
      return '';
  }
}

/** Text-markup rectangles: each text line inside the dragged box, clipped to it. */
function markupRects(lines, box, start, end) {
  const out = [];
  const inside = lines.filter((l) => l.y < box.y + box.h && l.y + l.h > box.y && l.x < box.x + box.w && l.x + l.w > box.x);
  if (!inside.length) return out;
  // Single line dragged across: from the start to the end point on that line.
  const single = inside.length === 1 || Math.abs(end.y - start.y) < inside[0].h * 0.6;
  const sorted = inside.sort((a, b) => a.y - b.y || a.x - b.x);
  sorted.forEach((l, i) => {
    let x0 = l.x;
    let x1 = l.x + l.w;
    if (single || sorted.length === 1) {
      x0 = Math.max(l.x, box.x);
      x1 = Math.min(l.x + l.w, box.x + box.w);
    } else {
      const first = i === 0;
      const last = i === sorted.length - 1;
      const top = start.y <= end.y ? start : end;
      const bot = start.y <= end.y ? end : start;
      if (first) x0 = Math.max(l.x, top.x);
      if (last) x1 = Math.min(l.x + l.w, bot.x);
    }
    if (x1 - x0 > 1) out.push({ x: x0, y: l.y, w: x1 - x0, h: l.h });
  });
  return out;
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Background and text colour of a line, read from the rendered page. */
function sampleColors(canvas, p, line) {
  const out = { bg: '#ffffff', fg: '#111111' };
  try {
    if (!canvas.width) return out;
    const k = canvas.width / p.w;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const x = Math.max(0, Math.floor((line.x - 2) * k));
    const y = Math.max(0, Math.floor((line.y - 2) * k));
    const w = Math.max(1, Math.min(canvas.width - x, Math.ceil((line.w + 4) * k)));
    const hh = Math.max(1, Math.min(canvas.height - y, Math.ceil((line.h + 4) * k)));
    const d = ctx.getImageData(x, y, w, hh).data;
    const lum = (i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const hex = (i) => `#${[d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    // Background: the most common colour on the box edge. Text: the pixel least like it.
    const counts = new Map();
    const edge = [];
    for (let xx = 0; xx < w; xx++) edge.push((xx) * 4, ((hh - 1) * w + xx) * 4);
    for (let yy = 0; yy < hh; yy++) edge.push((yy * w) * 4, (yy * w + w - 1) * 4);
    for (const i of edge) {
      const c = hex(i);
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    out.bg = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const bgi = edge.find((i) => hex(i) === out.bg);
    const bl = lum(bgi);
    let best = -1;
    let bi = 0;
    for (let i = 0; i < d.length; i += 4) {
      const diff = Math.abs(lum(i) - bl) + Math.abs(d[i] - d[bgi]) + Math.abs(d[i + 2] - d[bgi + 2]);
      if (diff > best) {
        best = diff;
        bi = i;
      }
    }
    if (best > 60) out.fg = hex(bi);
  } catch {
    /* tainted or missing canvas */
  }
  return out;
}

function guessFont(line) {
  const n = `${line.fname} ${line.family}`.toLowerCase();
  const sys = session.fonts;
  const pick = (id) => (sys.some((f) => f.id === id) ? id : null);
  const table = [
    [/calibri/, 'calibri'], [/cambria/, 'cambria'], [/segoe/, 'segoe'], [/verdana/, 'verdana'], [/tahoma/, 'tahoma'], [/georgia/, 'georgia'],
    [/trebuchet/, 'trebuchet'], [/garamond/, 'garamond'], [/consolas/, 'consolas'], [/comic/, 'comic'], [/couriernew|courier new/, 'couriernew'],
    [/arial|helvetica/, null], [/times/, null],
  ];
  for (const [re, id] of table) if (re.test(n) && id && pick(id)) return id;
  if (/courier|mono|consol/.test(n)) return 'courier';
  if (/times|serif|roman|georgia|garamond|cambria|minion|book/.test(n) && !/sans/.test(n)) return 'times';
  return 'helv';
}

/** Drag & drop reordering inside a list of elements with data-id. */
export function enableDragReorder(list, sel, onMove, { selected = () => [] } = {}) {
  let dragIds = null;
  let marker = null;
  const clear = () => {
    marker?.remove();
    marker = null;
  };
  list.addEventListener('dragstart', (e) => {
    const el = e.target.closest(sel);
    if (!el) return;
    const s = selected();
    dragIds = s.includes(el.dataset.id) ? s : [el.dataset.id];
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-pdfbot-pages', dragIds.join(','));
    el.classList.add('dragging');
  });
  list.addEventListener('dragend', (e) => {
    e.target.closest(sel)?.classList.remove('dragging');
    dragIds = null;
    clear();
  });
  const targetIndex = (e) => {
    const items = [...list.querySelectorAll(sel)];
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      const horizontal = items.length > 1 && Math.abs(items[1].getBoundingClientRect().top - items[0].getBoundingClientRect().top) < 4;
      const before = horizontal || list.classList.contains('grid')
        ? e.clientY < r.bottom && (e.clientY < r.top || e.clientX < r.left + r.width / 2)
        : e.clientY < r.top + r.height / 2;
      if (before) return { i, el: items[i] };
    }
    return { i: items.length, el: null };
  };
  list.addEventListener('dragover', (e) => {
    if (!dragIds) return;
    e.preventDefault();
    const { el } = targetIndex(e);
    if (!marker) {
      marker = document.createElement('div');
      marker.className = 'drop-marker';
    }
    if (el) list.insertBefore(marker, el);
    else list.appendChild(marker);
  });
  list.addEventListener('drop', (e) => {
    if (!dragIds) return;
    e.preventDefault();
    clear();
    const { i } = targetIndex(e);
    const ids = dragIds;
    dragIds = null;
    onMove(ids, i);
  });
}

export { STD_FONTS };
