// The properties panel on the right of the editor.
import { icon } from './icons.js';
import { $, $$, h, esc, api, clamp } from './util.js';
import { displaySize, pageRotation, PAGE_SIZES, objectBox } from './model.js';
import { STD_FONTS } from './engine.js';
import { session } from './docs.js';
import { PALETTE, HIGHLIGHTS, labelFor, TOOLS, SHAPES } from './editor.js';

let recent = [];

function rememberColor(c) {
  if (!c || PALETTE.includes(c) || HIGHLIGHTS.includes(c)) return;
  recent = [c, ...recent.filter((x) => x !== c)].slice(0, 8);
  api.setSettings({ recentColors: recent }).catch(() => {});
}

export function initProps(settings) {
  recent = settings.recentColors || [];
}

function section(title, body, extra = '') {
  return `<section class="pp-sec"><div class="pp-title"><span>${esc(title)}</span>${extra}</div>${body}</section>`;
}

function colorRow(id, value, { palette = PALETTE, none = false, label = '' } = {}) {
  const cur = (value || '').toLowerCase();
  const sw = (c) => `<button class="sw${cur === c ? ' on' : ''}" data-c="${c}" style="--c:${c}" title="${c}" aria-label="${c}"></button>`;
  return `<div class="pp-row col" data-color="${id}">${label ? `<label class="pp-l">${esc(label)}</label>` : ''}<div class="swatches">
    ${none ? `<button class="sw none${!cur ? ' on' : ''}" data-c="" title="None" aria-label="None"></button>` : ''}
    ${palette.map(sw).join('')}
    ${recent.filter((c) => !palette.includes(c)).slice(0, 4).map(sw).join('')}
    <label class="sw custom" title="Custom colour…"><input type="color" value="${/^#[0-9a-f]{6}$/i.test(cur) ? cur : '#000000'}" aria-label="Custom colour"></label>
  </div></div>`;
}

function slider(id, label, value, min, max, step, fmt = (v) => v) {
  return `<div class="pp-row"><label class="pp-l" for="${id}">${esc(label)}</label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}"><span class="pp-v" id="${id}-v">${fmt(value)}</span></div>`;
}

function fontOptions(cur) {
  const std = Object.entries(STD_FONTS).map(([k, f]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(f.name)}</option>`).join('');
  const sys = session.fonts.map((f) => `<option value="${f.id}"${f.id === cur ? ' selected' : ''} style="font-family:'${esc(f.css)}'">${esc(f.name)}</option>`).join('');
  return `<optgroup label="Standard PDF fonts">${std}</optgroup>${sys ? `<optgroup label="Installed fonts (embedded)">${sys}</optgroup>` : ''}`;
}

function textControls(st) {
  return `
    <div class="pp-row"><select id="pp-font" class="pp-select" aria-label="Font">${fontOptions(st.font)}</select></div>
    <div class="pp-row">
      <div class="num"><button data-step="-1" aria-label="Smaller">−</button><input id="pp-size" type="number" min="3" max="400" step="0.5" value="${st.size}" aria-label="Font size"><button data-step="1" aria-label="Bigger">+</button></div>
      <div class="seg seg-sm">
        <button id="pp-b" aria-pressed="${!!st.bold}" title="Bold (Ctrl+B)">${icon('bold', 15)}</button>
        <button id="pp-i" aria-pressed="${!!st.italic}" title="Italic (Ctrl+I)">${icon('italic', 15)}</button>
        <button id="pp-u" aria-pressed="${!!st.underline}" title="Underline">${icon('underline', 15)}</button>
      </div>
    </div>
    <div class="pp-row"><div class="seg seg-sm" id="pp-align">
      ${['left', 'center', 'right'].map((a) => `<button data-align="${a}" aria-pressed="${(st.align || 'left') === a}" title="Align ${a}">${icon(a === 'left' ? 'alignLeft' : a === 'center' ? 'alignCenter' : 'alignRight', 15)}</button>`).join('')}
    </div></div>
    ${colorRow('color', st.color, { label: 'Colour' })}
    ${colorRow('bg', st.bg, { none: true, label: 'Background', palette: ['#ffffff', '#fff59d', '#c8e6c9', '#bbdefb', '#f8bbd0', '#111111'] })}
    ${slider('pp-op', 'Opacity', st.opacity ?? 1, 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}`;
}

function shapeControls(st, type) {
  const fillable = type === 'rect' || type === 'ellipse';
  return `${colorRow('color', st.stroke, { label: fillable ? 'Outline' : 'Colour', none: fillable })}
    ${fillable ? colorRow('fill', st.fill, { none: true, label: 'Fill' }) : ''}
    ${slider('pp-w', 'Thickness', st.width ?? 2, 0.5, 20, 0.5, (v) => `${v} pt`)}
    ${slider('pp-op', 'Opacity', st.opacity ?? 1, 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}`;
}

/** Re-renders the panel for the editor's current state. */
export function renderProps(ed, hooks) {
  const el = ed.propsEl;
  if (!ed.doc || el.hidden) return;
  const doc = ed.doc;
  const found = ed.selected();
  let html = '';
  let st = null;
  let kind = null;

  if (found.length) {
    const o = found[0].obj;
    kind = o.type;
    st = o.type === 'ink' ? { stroke: o.stroke, width: o.width, opacity: o.opacity } : o;
    const title = found.length > 1 ? `${found.length} objects` : labelFor(o.type);
    let body = '';
    if (o.type === 'text') body = textControls(o) + (o.cover ? '<p class="pp-hint">Edited text from the document. The original is taken out of the file when you save. Delete this box to bring it back.</p>' : '');
    else if (['rect', 'ellipse', 'line', 'arrow', 'ink'].includes(o.type)) body = shapeControls(st, o.type);
    else if (o.type === 'highlight') body = colorRow('color', o.color, { palette: HIGHLIGHTS, label: 'Colour' }) + slider('pp-op', 'Strength', o.opacity ?? 0.45, 0.15, 0.9, 0.05, (v) => `${Math.round(v * 100)}%`);
    else if (o.type === 'underline' || o.type === 'strike') body = colorRow('color', o.color, { label: 'Colour' });
    else if (o.type === 'image') body = slider('pp-op', 'Opacity', o.opacity ?? 1, 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`) + `<div class="pp-row"><button class="btn-outline btn-sm" id="pp-rot">${icon('rotate', 15)}Rotate 90°</button></div>`;
    else if (o.type === 'stamp') {
      body = `<label class="field">Text<input id="pp-stamp" value="${esc(o.text)}" maxlength="40"></label>
        <label class="field">Second line<input id="pp-stamp-sub" value="${esc(o.sub || '')}" maxlength="80" placeholder="e.g. name or date"></label>
        ${colorRow('color', o.color, { label: 'Colour', palette: ['#2e7d32', '#1565c0', '#c62828', '#ef6c00', '#6d4c41', '#455a64', '#5e35b1', '#111111'] })}
        ${slider('pp-op', 'Opacity', o.opacity ?? 1, 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}
        <div class="pp-row"><button class="btn-outline btn-sm" id="pp-rot">${icon('rotate', 15)}Rotate 90°</button></div>`;
    } else if (o.type === 'note') {
      body = `<label class="field">Comment<textarea id="prop-note" rows="5" placeholder="Type your comment">${esc(o.text)}</textarea></label>
        <p class="pp-hint">${esc(o.author || 'You')} · ${esc(new Date(o.date || Date.now()).toLocaleString())}. Saved as a real PDF comment other apps can read.</p>
        ${colorRow('color', o.color, { label: 'Colour', palette: ['#f5c400', '#ff8a65', '#81c784', '#64b5f6', '#ba68c8', '#e0e0e0'] })}`;
    } else if (o.type === 'whiteout') body = colorRow('fill', o.fill || '#ffffff', { label: 'Fill', palette: ['#ffffff', '#f6f7f9', '#fffde7', '#000000'] }) + '<p class="pp-hint">Covers what is underneath. To remove text from the file for good, use Redact.</p>';
    else if (o.type === 'link') {
      const where = o.url ? o.url.replace(/^mailto:/i, '') : `Page ${ed.doc.pageIndex(o.target) + 1}`;
      body = `<div class="pp-row"><span class="pp-l">Goes to</span><strong class="ellipsis" title="${esc(where)}">${esc(o.url || ed.doc.pageIndex(o.target) >= 0 ? where : 'a deleted page')}</strong></div>
        <div class="pp-row"><button class="btn-outline btn-sm" id="pp-link">${icon('link', 15)}Change…</button></div>
        <p class="pp-hint">A clickable area in the saved PDF. The dashed outline only shows in BoniPDF.</p>`;
    } else if (o.type === 'redact') body = `<p class="pp-note warn">${icon('shield', 16)}<span>This area is blacked out when you save. The text and pictures under it are removed from the file and can't be recovered.</span></p>`;
    const b = objectBox(o);
    body += `<p class="pp-hint">Position ${Math.round(b.x)}, ${Math.round(b.y)} · ${Math.round(b.w)} × ${Math.round(b.h)} pt</p>`;
    html += section(title, body);
    html += section('Arrange', `<div class="pp-actions">
      <button class="btn-outline btn-sm" id="pp-dup" title="Ctrl+D">${icon('duplicate', 15)}Duplicate</button>
      <button class="btn-outline btn-sm" id="pp-front">${icon('layerUp', 15)}Front</button>
      <button class="btn-outline btn-sm" id="pp-back">${icon('layerDown', 15)}Back</button>
      <button class="btn-outline btn-sm danger-text" id="pp-del" title="Delete">${icon('trash', 15)}Delete</button></div>`);
  } else {
    const t = TOOLS.find((x) => x && x.id === ed.tool);
    const key = ed.styleKey();
    st = key ? ed.styles[key] : null;
    kind = key;
    const hint = {
      select: 'Click an object to change it. Double-click text to edit it. Drag pages in the sidebar to reorder them.',
      hand: 'Drag to move around. You can also hold Space with any tool.',
      edittext: 'Click a line of text to change it, or drag across several lines to edit a whole paragraph. BoniPDF matches the font, size and colour, and the old text is taken out of the file when you save.',
      text: 'Click where the text should go, then type.',
      highlight: 'Drag across text. Works line by line, like selecting text.',
      underline: 'Drag across text to underline it.',
      strike: 'Drag across text to strike it through.',
      draw: 'Draw with the mouse or a pen.',
      shape: 'Drag to draw. Hold Shift for squares, circles and straight angles.',
      note: 'Click to place a comment.',
      whiteout: 'Drag over an area to cover it.',
      redact: 'Drag over anything that must be removed for good. You can also use Find → Redact all.',
      crop: 'Drag over the part of the page to keep.',
      link: 'Drag over text or an area, then enter a web address, an e-mail address or a page number.',
    }[ed.tool];
    if (t && ed.tool !== 'select') {
      let body = `<p class="pp-hint">${esc(hint || '')}</p>`;
      if (key === 'text' && ed.tool === 'text') body += textControls(st);
      else if (['rect', 'ellipse', 'line', 'arrow'].includes(key)) body += shapeControls(st, key);
      else if (key === 'draw') body += shapeControls(st, 'ink');
      else if (key === 'highlight') body += colorRow('color', st.color, { palette: HIGHLIGHTS, label: 'Colour' }) + slider('pp-op', 'Strength', st.opacity, 0.15, 0.9, 0.05, (v) => `${Math.round(v * 100)}%`);
      else if (key === 'underline' || key === 'strike') body += colorRow('color', st.color, { label: 'Colour' });
      else if (key === 'whiteout') body += colorRow('fill', st.fill, { label: 'Fill', palette: ['#ffffff', '#f6f7f9', '#fffde7', '#000000'] });
      else if (key === 'note') body += colorRow('color', st.color, { label: 'Colour', palette: ['#f5c400', '#ff8a65', '#81c784', '#64b5f6', '#ba68c8', '#e0e0e0'] });
      if (ed.tool === 'shape') body = `<div class="seg seg-sm pp-shapes">${SHAPES.map((s) => `<button data-shape="${s.id}" aria-pressed="${ed.shape === s.id}" title="${s.label}">${icon(s.icon, 15)}</button>`).join('')}</div>${body}`;
      if (ed.tool === 'crop') {
        const p = ed.page;
        body += `<div class="pp-actions">
          <button class="btn-outline btn-sm" id="pp-crop-all" ${p?.crop ? '' : 'disabled'}>${icon('crop', 15)}Same crop on all pages</button>
          <button class="btn-outline btn-sm" id="pp-crop-clear" ${p?.crop ? '' : 'disabled'}>${icon('x', 15)}Remove crop</button></div>`;
      }
      html += section(t.label === 'Shapes' ? SHAPES.find((s) => s.id === ed.shape).label : t.label, body);
    }
    html += pagePanel(ed);
    html += docPanel(ed);
  }
  el.innerHTML = html;
  wire(ed, el, kind, found, hooks);
}

function pagePanel(ed) {
  const p = ed.page;
  if (!p) return '';
  const ds = displaySize(p);
  const named = Object.values(PAGE_SIZES).find((s) => (Math.abs(s.w - ds.w) < 2 && Math.abs(s.h - ds.h) < 2) || (Math.abs(s.h - ds.w) < 2 && Math.abs(s.w - ds.h) < 2));
  const mm = (pt) => Math.round((pt / 72) * 25.4);
  const body = `<p class="pp-hint">${named ? `${named.name} ${ds.w > ds.h ? 'landscape' : 'portrait'} · ` : ''}${mm(ds.w)} × ${mm(ds.h)} mm${pageRotation(p) ? ` · rotated ${pageRotation(p)}°` : ''}${p.crop ? ' · cropped' : ''}</p>
    <div class="pp-actions">
      <button class="btn-outline btn-sm" id="pg-rl" title="Rotate left">${icon('rotateLeft', 15)}</button>
      <button class="btn-outline btn-sm" id="pg-rr" title="Rotate right">${icon('rotate', 15)}</button>
      <button class="btn-outline btn-sm" id="pg-blank" title="Insert a blank page after this one">${icon('blank', 15)}Blank</button>
      <button class="btn-outline btn-sm" id="pg-dup" title="Duplicate this page">${icon('duplicate', 15)}</button>
      <button class="btn-outline btn-sm" id="pg-extract" title="Save this page as a new PDF">${icon('extract', 15)}</button>
      <button class="btn-outline btn-sm danger-text" id="pg-del" title="Delete this page">${icon('trash', 15)}</button>
    </div>`;
  return section(`Page ${ed.current + 1} of ${ed.doc.pages.length}`, body);
}

function docPanel(ed) {
  const d = ed.doc;
  const flags = [
    d.watermark ? 'Watermark' : '',
    d.headerFooter ? 'Header & footer' : '',
    d.security ? 'Password protected' : '',
    Object.keys(d.forms).length ? `${Object.keys(d.forms).length} form field${Object.keys(d.forms).length === 1 ? '' : 's'} filled` : '',
  ].filter(Boolean);
  const hasForms = !!d.hasForms;
  return section('Document', `
    ${flags.length ? `<div class="chips">${flags.map((f) => `<span class="chip sm">${esc(f)}</span>`).join('')}</div>` : ''}
    <div class="pp-list">
      <button class="pp-link" data-act="watermark">${icon('watermark', 16)}<span>Watermark</span>${icon('next', 14)}</button>
      <button class="pp-link" data-act="headerFooter">${icon('hash', 16)}<span>Page numbers, header &amp; footer</span>${icon('next', 14)}</button>
      <button class="pp-link" data-act="properties">${icon('info', 16)}<span>Title, author &amp; keywords</span>${icon('next', 14)}</button>
      <button class="pp-link" data-act="protect">${icon('lock', 16)}<span>${d.security ? 'Change or remove password' : 'Protect with password'}</span>${icon('next', 14)}</button>
      <button class="pp-link" data-act="organize">${icon('grid', 16)}<span>Organize pages</span>${icon('next', 14)}</button>
    </div>
    ${hasForms || d.flattenForms ? `<div class="switch-row"><span class="t"><b>Flatten form when saving</b><span>Fields become normal text that can't be changed</span></span><button class="switch" id="pp-flatten" role="switch" aria-checked="${!!d.flattenForms}"></button></div>` : ''}`);
}

function wire(ed, el, kind, found, hooks) {
  const sel = found.length > 0;
  const apply = (patch) => ed.applyStyle(patch);
  // colours
  for (const row of $$('[data-color]', el)) {
    const which = row.dataset.color; // color | bg | fill
    const set = (c) => {
      rememberColor(c);
      const v = c || null;
      if (which === 'color') {
        if (['rect', 'ellipse', 'line', 'arrow', 'draw', 'ink'].includes(kind)) apply(sel ? { color: v } : { stroke: v });
        else apply({ color: v });
      } else apply({ [which]: v });
      for (const b of $$('.sw', row)) b.classList.toggle('on', (b.dataset.c || '') === (c || ''));
    };
    row.addEventListener('click', (e) => {
      const b = e.target.closest('.sw[data-c]');
      if (b) set(b.dataset.c);
    });
    const inp = $('input[type=color]', row);
    inp.addEventListener('input', () => set(inp.value));
  }
  const bindRange = (id, key, fmt) => {
    const r = $(`#${id}`, el);
    if (!r) return;
    r.addEventListener('input', () => {
      $(`#${id}-v`, el).textContent = fmt(+r.value);
      apply({ [key]: +r.value });
    });
  };
  bindRange('pp-op', 'opacity', (v) => `${Math.round(v * 100)}%`);
  bindRange('pp-w', 'width', (v) => `${v} pt`);
  const font = $('#pp-font', el);
  if (font) font.onchange = () => apply({ font: font.value });
  const size = $('#pp-size', el);
  if (size) {
    size.onchange = () => apply({ size: clamp(+size.value || 12, 3, 400) });
    for (const b of $$('[data-step]', el)) {
      b.onclick = () => {
        size.value = clamp((+size.value || 12) + +b.dataset.step, 3, 400);
        apply({ size: +size.value });
      };
    }
  }
  for (const [id, key] of [['pp-b', 'bold'], ['pp-i', 'italic'], ['pp-u', 'underline']]) {
    const b = $(`#${id}`, el);
    if (b) b.onclick = () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      apply({ [key]: on });
    };
  }
  for (const b of $$('[data-align]', el)) b.onclick = () => {
    for (const x of $$('[data-align]', el)) x.setAttribute('aria-pressed', String(x === b));
    apply({ align: b.dataset.align });
  };
  for (const b of $$('[data-shape]', el)) b.onclick = () => {
    ed.shape = b.dataset.shape;
    ed.setTool('shape');
    $('[data-tool="shape"] svg', ed.root).outerHTML = icon(SHAPES.find((s) => s.id === ed.shape).icon, 18);
  };
  // object specific
  const o = found[0]?.obj;
  const stamp = $('#pp-stamp', el);
  if (stamp) stamp.oninput = () => ed.change('Edit stamp', () => (o.text = stamp.value.toUpperCase()), { merge: `stamp:${o.id}` });
  const stampSub = $('#pp-stamp-sub', el);
  if (stampSub) stampSub.oninput = () => ed.change('Edit stamp', () => (o.sub = stampSub.value), { merge: `stampsub:${o.id}` });
  const note = $('#prop-note', el);
  if (note) note.oninput = () => ed.change('Edit comment', () => (o.text = note.value), { merge: `note:${o.id}` });
  const lnk = $('#pp-link', el);
  if (lnk) lnk.onclick = async () => {
    const t = await ed.askLinkTarget(o);
    if (t) ed.change('Change link', () => Object.assign(ed.doc.findObject(o.id)?.obj || {}, t));
  };
  const rot = $('#pp-rot', el);
  if (rot) rot.onclick = () => ed.change('Rotate', () => {
    const cx = o.x + o.w / 2;
    const cy = o.y + o.h / 2;
    o.orient = ((o.orient || 0) + 270) % 360;
    [o.w, o.h] = [o.h, o.w];
    o.x = cx - o.w / 2;
    o.y = cy - o.h / 2;
  });
  $('#pp-dup', el)?.addEventListener('click', () => ed.duplicateSel());
  $('#pp-front', el)?.addEventListener('click', () => ed.orderSel(1));
  $('#pp-back', el)?.addEventListener('click', () => ed.orderSel(-1));
  $('#pp-del', el)?.addEventListener('click', () => ed.deleteSel());
  // crop
  $('#pp-crop-all', el)?.addEventListener('click', () => {
    const c = ed.page.crop;
    ed.change('Crop all pages', () => ed.doc.pages.forEach((p) => {
      if (p.w >= c.x + c.w && p.h >= c.y + c.h) p.crop = { ...c };
    }));
  });
  $('#pp-crop-clear', el)?.addEventListener('click', () => ed.change('Remove crop', () => ed.doc.pages.forEach((p) => (p.crop = null))));
  // page
  const p = ed.page;
  $('#pg-rl', el)?.addEventListener('click', () => ed.change('Rotate page', () => ed.doc.rotatePages([p.id], -90)));
  $('#pg-rr', el)?.addEventListener('click', () => ed.change('Rotate page', () => ed.doc.rotatePages([p.id], 90)));
  $('#pg-blank', el)?.addEventListener('click', () => ed.insertBlank(ed.current + 1));
  $('#pg-dup', el)?.addEventListener('click', () => ed.change('Duplicate page', () => ed.doc.duplicatePages([p.id])));
  $('#pg-del', el)?.addEventListener('click', () => ed.deletePages([p.id]));
  $('#pg-extract', el)?.addEventListener('click', () => hooks.extract([p.id]));
  for (const b of $$('[data-act]', el)) b.onclick = () => hooks.action(b.dataset.act);
  const flat = $('#pp-flatten', el);
  if (flat) flat.onclick = () => ed.change('Flatten form', () => (ed.doc.flattenForms = !ed.doc.flattenForms));
  void h;
}
