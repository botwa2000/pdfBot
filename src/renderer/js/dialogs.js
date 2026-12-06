// Dialogs: signature, stamps, watermark, header & footer, properties, password, export.
import { icon } from './icons.js';
import { $, $$, h, esc, api, modal, toast, store, save, formatBytes, plural } from './util.js';
import { displaySize, PAGE_SIZES, parseRanges } from './model.js';
import { STD_FONTS, canvasToBytes } from './engine.js';
import { session } from './docs.js';
import { OCR_LANGS } from './ocr.js';

const fontSelect = (id, cur) => `<select id="${id}">${Object.entries(STD_FONTS).map(([k, f]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}${session.fonts.map((f) => `<option value="${f.id}"${f.id === cur ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}</select>`;

// ---------------------------------------------------------------- signature
/** Resolves with a PNG data URL of the signature, or null. */
export async function signatureDialog() {
  const saved = await api.signatures().catch(() => []);
  return modal({
    title: 'Add your signature',
    wide: true,
    ok: 'Place signature',
    build: (body, close, note) => {
      body.innerHTML = `
        ${saved.length ? `<div class="sig-saved"><span class="facet-title">Saved signatures</span><div class="sig-list">${saved.map((s, i) => `<div class="sig-item"><button type="button" class="sig-use" data-i="${i}" title="Use this signature"><img src="${s}" alt="Signature ${i + 1}"></button><button type="button" class="sig-del" data-i="${i}" title="Delete" aria-label="Delete saved signature">${icon('x', 14)}</button></div>`).join('')}</div></div>` : ''}
        <div class="seg sig-tabs" role="tablist"><button type="button" data-tab="draw" aria-pressed="true">${icon('pen', 15)}Draw</button><button type="button" data-tab="type" aria-pressed="false">${icon('type', 15)}Type</button><button type="button" data-tab="image" aria-pressed="false">${icon('image', 15)}Picture</button></div>
        <div class="sig-pane" data-pane="draw">
          <canvas class="sig-pad" id="sig-pad" width="1040" height="320"></canvas>
          <div class="sig-row"><span class="muted small">Sign with your mouse, touchpad or pen</span><span class="grow"></span>
            <div class="swatches">${['#111111', '#1d3f9e', '#0b5ed7'].map((c, i) => `<button type="button" class="sw${i === 0 ? ' on' : ''}" data-c="${c}" style="--c:${c}" aria-label="Ink ${c}"></button>`).join('')}</div>
            <button type="button" class="btn-ghost btn-sm" id="sig-clear">${icon('eraser', 15)}Clear</button></div>
        </div>
        <div class="sig-pane" data-pane="type" hidden>
          <label class="field">Your name<input id="sig-name" maxlength="60" value="${esc(session.settings.author || '')}" placeholder="Type your name"></label>
          <div class="sig-fonts" id="sig-fonts"></div>
        </div>
        <div class="sig-pane" data-pane="image" hidden>
          <button type="button" class="dropzone" id="sig-pick">${icon('image', 20)}Choose a picture of your signature (PNG or JPEG)</button>
          <label class="check"><input type="checkbox" id="sig-clean" checked> Make the white background transparent</label>
          <div class="sig-preview" id="sig-preview"></div>
        </div>
        <label class="check"><input type="checkbox" id="sig-remember" checked> Remember this signature on this PC</label>`;
      let tab = 'draw';
      let typedFont = '"Segoe Script", "Ink Free", "Brush Script MT", "Lucida Handwriting", cursive';
      let picture = null;
      let ink = '#111111';
      for (const b of $$('[data-tab]', body)) b.onclick = () => {
        tab = b.dataset.tab;
        for (const x of $$('[data-tab]', body)) x.setAttribute('aria-pressed', String(x === b));
        for (const p of $$('.sig-pane', body)) p.hidden = p.dataset.pane !== tab;
      };
      for (const b of $$('.sig-use', body)) b.onclick = () => close(saved[+b.dataset.i]);
      for (const b of $$('.sig-del', body)) b.onclick = async () => {
        await api.removeSignature(+b.dataset.i);
        b.closest('.sig-item').remove();
      };
      // drawing pad
      const pad = $('#sig-pad', body);
      const ctx = pad.getContext('2d');
      let drawing = false;
      let last = null;
      let empty = true;
      const pos = (e) => {
        const r = pad.getBoundingClientRect();
        return [((e.clientX - r.left) / r.width) * pad.width, ((e.clientY - r.top) / r.height) * pad.height];
      };
      pad.onpointerdown = (e) => {
        drawing = true;
        last = pos(e);
        pad.setPointerCapture(e.pointerId);
      };
      pad.onpointermove = (e) => {
        if (!drawing) return;
        const p = pos(e);
        const pressure = e.pressure && e.pointerType === 'pen' ? e.pressure : 0.5;
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2.5 + pressure * 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(...last);
        ctx.lineTo(...p);
        ctx.stroke();
        last = p;
        empty = false;
      };
      pad.onpointerup = () => (drawing = false);
      $('#sig-clear', body).onclick = () => {
        ctx.clearRect(0, 0, pad.width, pad.height);
        empty = true;
      };
      for (const b of $$('.sig-row .sw', body)) b.onclick = () => {
        ink = b.dataset.c;
        for (const x of $$('.sig-row .sw', body)) x.classList.toggle('on', x === b);
      };
      // typed
      const fonts = ['"Segoe Script", cursive', '"Ink Free", cursive', '"Brush Script MT", cursive', '"Lucida Handwriting", cursive', '"Comic Sans MS", cursive', 'Georgia, serif'];
      const renderFonts = () => {
        const name = $('#sig-name', body).value || 'Your Name';
        $('#sig-fonts', body).innerHTML = fonts.map((f) => `<button type="button" class="sig-font${f === typedFont ? ' on' : ''}" data-f='${esc(f)}' style='font-family:${esc(f)}'>${esc(name)}</button>`).join('');
        for (const b of $$('.sig-font', body)) b.onclick = () => {
          typedFont = b.dataset.f;
          renderFonts();
        };
      };
      typedFont = fonts[0];
      $('#sig-name', body).oninput = renderFonts;
      renderFonts();
      // picture
      $('#sig-pick', body).onclick = async () => {
        const [r] = await api.pick({ kinds: 'image', title: 'Signature picture', remember: false });
        if (!r || r.error) return;
        picture = r;
        const url = URL.createObjectURL(new Blob([r.bytes]));
        $('#sig-preview', body).innerHTML = `<img src="${url}" alt="">`;
      };
      body._result = async () => {
        if (tab === 'draw') {
          if (empty) return note('Draw your signature first'), null;
          return trimToPng(pad);
        }
        if (tab === 'type') {
          const name = $('#sig-name', body).value.trim();
          if (!name) return note('Type your name first'), null;
          const c = document.createElement('canvas');
          c.width = 1400;
          c.height = 300;
          const x = c.getContext('2d');
          x.font = `120px ${typedFont}`;
          x.fillStyle = '#111111';
          x.textBaseline = 'middle';
          x.fillText(name, 30, 160);
          return trimToPng(c);
        }
        if (!picture) return note('Choose a picture first'), null;
        const bmp = await createImageBitmap(new Blob([picture.bytes]));
        const c = document.createElement('canvas');
        const k = Math.min(1, 1200 / bmp.width);
        c.width = Math.round(bmp.width * k);
        c.height = Math.round(bmp.height * k);
        const x = c.getContext('2d');
        x.drawImage(bmp, 0, 0, c.width, c.height);
        if ($('#sig-clean', body).checked) {
          const d = x.getImageData(0, 0, c.width, c.height);
          for (let i = 0; i < d.data.length; i += 4) {
            const l = (d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3;
            if (l > 200) d.data[i + 3] = Math.max(0, Math.round(((255 - l) / 55) * 255));
          }
          x.putImageData(d, 0, 0);
        }
        return trimToPng(c);
      };
    },
    onOk: async (body) => {
      const url = await body._result();
      if (!url) return false;
      if ($('#sig-remember', body).checked) await api.addSignature(url).catch(() => {});
      return url;
    },
  });
}

/** Crops a canvas to its drawn content and returns a PNG data URL. */
function trimToPng(c) {
  const x = c.getContext('2d');
  const { data, width, height } = x.getImageData(0, 0, c.width, c.height);
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < height; y++) {
    for (let xx = 0; xx < width; xx++) {
      if (data[(y * width + xx) * 4 + 3] > 10) {
        if (xx < x0) x0 = xx;
        if (xx > x1) x1 = xx;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < x0) return null;
  const pad = 8;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// ---------------------------------------------------------------- stamps
export async function customStampDialog() {
  return modal({
    title: 'Custom stamp',
    ok: 'Create stamp',
    build: (body) => {
      body.innerHTML = `<label class="field">Text<input id="st-text" maxlength="30" placeholder="e.g. CHECKED"></label>
        <label class="field">Second line (optional)<input id="st-sub" maxlength="60" placeholder="e.g. your name or {date}"></label>
        <div class="field">Colour<div class="swatches" id="st-col">${['#2e7d32', '#1565c0', '#c62828', '#ef6c00', '#6d4c41', '#5e35b1', '#111111'].map((c, i) => `<button type="button" class="sw${i === 0 ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('')}</div></div>
        <div class="stamp-prev" id="st-prev"></div>`;
      let col = '#2e7d32';
      const prev = () => {
        const t = $('#st-text', body).value.toUpperCase() || 'STAMP';
        const s = $('#st-sub', body).value.replace('{date}', new Date().toLocaleDateString());
        $('#st-prev', body).innerHTML = `<div class="obj-stamp preview" style="color:${col};border:3px solid ${col}"><b>${esc(t)}</b>${s ? `<small>${esc(s)}</small>` : ''}</div>`;
      };
      for (const b of $$('#st-col .sw', body)) b.onclick = () => {
        col = b.dataset.c;
        for (const x of $$('#st-col .sw', body)) x.classList.toggle('on', x === b);
        prev();
      };
      $('#st-text', body).oninput = prev;
      $('#st-sub', body).oninput = prev;
      body._col = () => col;
      prev();
    },
    onOk: (body, note) => {
      const text = $('#st-text', body).value.trim().toUpperCase();
      if (!text) return note('Type the stamp text'), false;
      const s = { text, sub: $('#st-sub', body).value.trim().replace('{date}', new Date().toLocaleDateString()), color: body._col() };
      const list = store('customStamps', []);
      save('customStamps', [{ text: s.text, sub: $('#st-sub', body).value.trim(), color: s.color }, ...list.filter((x) => x.text !== s.text)].slice(0, 10));
      return s;
    },
  });
}

// ---------------------------------------------------------------- watermark
export async function watermarkDialog(doc) {
  const cur = doc.watermark || { text: 'CONFIDENTIAL', size: 64, color: '#d32f2f', opacity: 0.18, angle: 45, pages: 'all', font: 'helv', bold: true };
  return modal({
    title: 'Watermark',
    ok: doc.watermark ? 'Update watermark' : 'Add watermark',
    cancel: 'Cancel',
    build: (body, close) => {
      body.innerHTML = `
        <label class="field">Text<input id="wm-text" maxlength="80" value="${esc(cur.text)}"></label>
        <div class="date-row"><label class="field">Font${fontSelect('wm-font', cur.font || 'helv')}</label><label class="field">Size<input id="wm-size" type="number" min="8" max="300" value="${cur.size}"></label></div>
        <div class="field">Colour<div class="swatches" id="wm-col">${['#d32f2f', '#1565c0', '#2e7d32', '#ef6c00', '#5b6470', '#111111'].map((c) => `<button type="button" class="sw${c === cur.color ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('')}<label class="sw custom"><input type="color" id="wm-custom" value="${cur.color}"></label></div></div>
        <div class="pp-row"><label class="pp-l" for="wm-op">Opacity</label><input type="range" id="wm-op" min="0.05" max="0.8" step="0.01" value="${cur.opacity}"><span class="pp-v" id="wm-op-v">${Math.round(cur.opacity * 100)}%</span></div>
        <div class="pp-row"><label class="pp-l">Angle</label><div class="seg seg-sm" id="wm-angle">${[0, 30, 45, 60, 90].map((a) => `<button type="button" data-a="${a}" aria-pressed="${a === cur.angle}">${a}°</button>`).join('')}</div></div>
        <label class="field">Pages<input id="wm-pages" value="${esc(cur.pages || 'all')}" placeholder="all, or e.g. 1-3, 5"></label>
        ${doc.watermark ? `<button type="button" class="btn-ghost btn-sm danger-text" id="wm-remove">${icon('trash', 15)}Remove watermark</button>` : ''}`;
      let color = cur.color;
      let angle = cur.angle;
      for (const b of $$('#wm-col .sw[data-c]', body)) b.onclick = () => {
        color = b.dataset.c;
        for (const x of $$('#wm-col .sw', body)) x.classList.toggle('on', x === b);
      };
      $('#wm-custom', body).oninput = (e) => (color = e.target.value);
      for (const b of $$('#wm-angle button', body)) b.onclick = () => {
        angle = +b.dataset.a;
        for (const x of $$('#wm-angle button', body)) x.setAttribute('aria-pressed', String(x === b));
      };
      $('#wm-op', body).oninput = (e) => ($('#wm-op-v', body).textContent = `${Math.round(e.target.value * 100)}%`);
      $('#wm-remove', body)?.addEventListener('click', () => close('remove'));
      body._get = () => ({ color, angle });
    },
    onOk: (body, note) => {
      const text = $('#wm-text', body).value.trim();
      if (!text) return note('Type the watermark text'), false;
      const pages = $('#wm-pages', body).value.trim() || 'all';
      if (pages !== 'all' && !parseRanges(pages, doc.pages.length)) return note('Pages: use “all” or numbers like 1-3, 5'), false;
      const { color, angle } = body._get();
      return { text, size: Math.max(8, Math.min(300, +$('#wm-size', body).value || 64)), font: $('#wm-font', body).value, bold: true, color, opacity: +$('#wm-op', body).value, angle, pages };
    },
  });
}

// ---------------------------------------------------------------- header & footer
export async function headerFooterDialog(doc) {
  const cur = doc.headerFooter || { header: {}, footer: { center: 'Page {page} of {pages}' }, size: 10, color: '#333333', margin: 28, start: 1, pages: 'all', font: 'helv' };
  const slot = (where, al) => `<input data-slot="${where}.${al}" value="${esc(cur[where]?.[al] || '')}" placeholder="${al}">`;
  return modal({
    title: 'Page numbers, header & footer',
    wide: true,
    ok: doc.headerFooter ? 'Update' : 'Add',
    build: (body, close) => {
      body.innerHTML = `
        <div class="presets"><span class="facet-title">Quick presets</span><div class="chips">
          <button type="button" class="chip" data-p="c">Page 1 of 9 · bottom centre</button>
          <button type="button" class="chip" data-p="r">1 · bottom right</button>
          <button type="button" class="chip" data-p="t">Title + date · top</button>
          <button type="button" class="chip" data-p="b">Bates numbering</button></div></div>
        <div class="hf-grid">
          <span class="facet-title">Header</span>${slot('header', 'left')}${slot('header', 'center')}${slot('header', 'right')}
          <span class="facet-title">Footer</span>${slot('footer', 'left')}${slot('footer', 'center')}${slot('footer', 'right')}
        </div>
        <p class="muted small">Use {page}, {pages}, {date}, {title} and {file}. Text is placed upright even on rotated pages.</p>
        <div class="date-row">
          <label class="field">Font${fontSelect('hf-font', cur.font || 'helv')}</label>
          <label class="field">Size<input id="hf-size" type="number" min="5" max="48" value="${cur.size}"></label>
          <label class="field">Margin (pt)<input id="hf-margin" type="number" min="4" max="200" value="${cur.margin}"></label>
        </div>
        <div class="date-row">
          <label class="field">First number<input id="hf-start" type="number" min="0" max="999999" value="${cur.start}"></label>
          <label class="field">Pages<input id="hf-pages" value="${esc(cur.pages || 'all')}" placeholder="all, or 2-"></label>
          <label class="field">Colour<input id="hf-color" type="color" value="${cur.color}"></label>
        </div>
        ${doc.headerFooter ? `<button type="button" class="btn-ghost btn-sm danger-text" id="hf-remove">${icon('trash', 15)}Remove header &amp; footer</button>` : ''}`;
      const set = (s, v) => ($(`[data-slot="${s}"]`, body).value = v);
      const presets = {
        c: () => set('footer.center', 'Page {page} of {pages}'),
        r: () => set('footer.right', '{page}'),
        t: () => {
          set('header.left', '{title}');
          set('header.right', '{date}');
        },
        b: () => {
          set('footer.right', 'DOC-{page}');
          $('#hf-start', body).value = 1;
        },
      };
      for (const b of $$('[data-p]', body)) b.onclick = () => presets[b.dataset.p]();
      $('#hf-remove', body)?.addEventListener('click', () => close('remove'));
    },
    onOk: (body, note) => {
      const out = { header: {}, footer: {} };
      let any = false;
      for (const i of $$('[data-slot]', body)) {
        const [w, a] = i.dataset.slot.split('.');
        if (i.value.trim()) {
          out[w][a] = i.value.trim();
          any = true;
        }
      }
      if (!any) return note('Fill in at least one box'), false;
      const pages = $('#hf-pages', body).value.trim() || 'all';
      if (pages !== 'all' && !parseRanges(pages, doc.pages.length)) return note('Pages: use “all” or numbers like 2-'), false;
      return { ...out, font: $('#hf-font', body).value, size: +$('#hf-size', body).value || 10, margin: +$('#hf-margin', body).value || 28, start: Number.isFinite(+$('#hf-start', body).value) ? +$('#hf-start', body).value : 1, pages, color: $('#hf-color', body).value };
    },
  });
}

// ---------------------------------------------------------------- properties
export async function propertiesDialog(doc) {
  const m = doc.meta;
  const p0 = doc.pages[0];
  const ds = p0 ? displaySize(p0) : null;
  const named = ds && Object.values(PAGE_SIZES).find((s) => (Math.abs(s.w - ds.w) < 2 && Math.abs(s.h - ds.h) < 2) || (Math.abs(s.h - ds.w) < 2 && Math.abs(s.w - ds.h) < 2));
  const objects = doc.pages.reduce((n, p) => n + p.objects.length, 0);
  return modal({
    title: 'Document properties',
    ok: 'Save',
    build: (body) => {
      body.innerHTML = `
        <label class="field">Title<input id="pr-title" value="${esc(m.title)}" maxlength="300"></label>
        <label class="field">Author<input id="pr-author" value="${esc(m.author)}" maxlength="200"></label>
        <label class="field">Subject<input id="pr-subject" value="${esc(m.subject)}" maxlength="300"></label>
        <label class="field">Keywords<input id="pr-kw" value="${esc(m.keywords)}" maxlength="500" placeholder="comma, separated"></label>
        <dl class="facts">
          <dt>File</dt><dd>${esc(doc.name)}${doc.fileSize ? ` · ${formatBytes(doc.fileSize)}` : ''}</dd>
          <dt>Pages</dt><dd>${plural(doc.pages.length, 'page')}${ds ? ` · ${named ? `${named.name}, ` : ''}${Math.round((ds.w / 72) * 25.4)} × ${Math.round((ds.h / 72) * 25.4)} mm` : ''}</dd>
          <dt>Your changes</dt><dd>${objects ? plural(objects, 'object') : 'none yet'}</dd>
          <dt>Security</dt><dd>${doc.security ? 'Password protected' : 'Not protected'}</dd>
        </dl>`;
    },
    onOk: (body) => ({ title: $('#pr-title', body).value.trim(), author: $('#pr-author', body).value.trim(), subject: $('#pr-subject', body).value.trim(), keywords: $('#pr-kw', body).value.trim() }),
  });
}

// ---------------------------------------------------------------- password
export async function protectDialog(doc) {
  const s = doc.security;
  const perm = s?.permissions || {};
  const on = (k, d = true) => (perm[k] === undefined ? d : !!perm[k]);
  return modal({
    title: s ? 'Password protection' : 'Protect with a password',
    ok: s ? 'Update' : 'Protect',
    build: (body, close) => {
      body.innerHTML = `
        <p class="muted">The document is encrypted with AES-256. Anyone who opens it needs the password.</p>
        <label class="field">Password to open<input id="pw1" type="password" autocomplete="new-password" value="${esc(s?.userPassword || '')}"></label>
        <label class="field">Repeat password<input id="pw2" type="password" autocomplete="new-password" value="${esc(s?.userPassword || '')}"></label>
        <details class="adv"><summary>Permissions (owner password)</summary>
          <p class="muted small">PDF readers that respect permissions block these actions unless the owner password is used.</p>
          <label class="field">Owner password<input id="pw-owner" type="password" autocomplete="new-password" placeholder="Optional — different from the one above" value="${esc(s && s.ownerPassword !== s.userPassword ? s.ownerPassword : '')}"></label>
          <label class="check"><input type="checkbox" id="pm-print" ${on('printing') ? 'checked' : ''}> Allow printing</label>
          <label class="check"><input type="checkbox" id="pm-copy" ${on('copying') ? 'checked' : ''}> Allow copying text and pictures</label>
          <label class="check"><input type="checkbox" id="pm-modify" ${on('modifying') ? 'checked' : ''}> Allow changes</label>
          <label class="check"><input type="checkbox" id="pm-annot" ${on('annotating') ? 'checked' : ''}> Allow comments</label>
          <label class="check"><input type="checkbox" id="pm-forms" ${on('fillingForms') ? 'checked' : ''}> Allow filling in forms</label>
        </details>
        ${s ? `<button type="button" class="btn-ghost btn-sm danger-text" id="pw-remove">${icon('unlock', 15)}Remove password</button>` : ''}`;
      $('#pw-remove', body)?.addEventListener('click', () => close('remove'));
    },
    onOk: (body, note) => {
      const a = $('#pw1', body).value;
      if (a.length < 4) return note('Use at least 4 characters'), false;
      if (a !== $('#pw2', body).value) return note("The passwords don't match"), false;
      const owner = $('#pw-owner', body).value;
      return {
        userPassword: a,
        ownerPassword: owner || a,
        permissions: {
          printing: $('#pm-print', body).checked ? 'highResolution' : false,
          copying: $('#pm-copy', body).checked,
          modifying: $('#pm-modify', body).checked,
          annotating: $('#pm-annot', body).checked,
          fillingForms: $('#pm-forms', body).checked,
          contentAccessibility: true,
          documentAssembly: $('#pm-modify', body).checked,
        },
      };
    },
  });
}

// ---------------------------------------------------------------- export pictures
export async function exportImagesDialog(doc, preselected = null) {
  return modal({
    title: 'Save pages as pictures',
    ok: 'Choose folder…',
    build: (body) => {
      body.innerHTML = `
        <div class="pp-row"><label class="pp-l">Format</label><div class="seg seg-sm" id="ex-fmt"><button type="button" data-v="png" aria-pressed="true">PNG</button><button type="button" data-v="jpg" aria-pressed="false">JPEG</button></div></div>
        <div class="pp-row"><label class="pp-l">Quality</label><div class="seg seg-sm" id="ex-dpi"><button type="button" data-v="72" aria-pressed="false">Screen</button><button type="button" data-v="150" aria-pressed="true">Standard</button><button type="button" data-v="300" aria-pressed="false">Print (300 dpi)</button></div></div>
        <label class="field">Pages<input id="ex-pages" value="${preselected ? esc(rangesOf(doc, preselected)) : 'all'}" placeholder="all, or e.g. 1-3, 5"></label>`;
      for (const g of ['#ex-fmt', '#ex-dpi']) for (const b of $$(`${g} button`, body)) b.onclick = () => $$(`${g} button`, body).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    },
    onOk: (body, note) => {
      const pages = $('#ex-pages', body).value.trim() || 'all';
      const idx = parseRanges(pages, doc.pages.length);
      if (!idx) return note('Pages: use “all” or numbers like 1-3, 5'), false;
      return { format: $('#ex-fmt [aria-pressed="true"]', body).dataset.v, dpi: +$('#ex-dpi [aria-pressed="true"]', body).dataset.v, pageIds: idx.map((i) => doc.pages[i].id) };
    },
  });
}

/** Text recognition: languages, pages, and whether to skip pages that already have text. */
export async function ocrDialog(doc, preselected = null) {
  const saved = store('ocrLangs', ['eng']);
  return modal({
    title: 'Recognize text (OCR)',
    ok: 'Recognize',
    build: (body) => {
      body.innerHTML = `
        <p class="pp-hint">Reads the text of scanned pages so you can search, select, copy and edit it, and saves it in the PDF. Everything happens on this PC.</p>
        <fieldset class="ocr-langs"><legend>Languages in the document</legend>
          ${OCR_LANGS.map((l) => `<label class="check"><input type="checkbox" value="${l.id}" ${saved.includes(l.id) ? 'checked' : ''}> ${esc(l.label)}</label>`).join('')}
        </fieldset>
        <label class="field">Pages<input id="ocr-pages" value="${preselected ? esc(rangesOf(doc, preselected)) : 'all'}" placeholder="all, or e.g. 1-3, 5"></label>
        <label class="check"><input type="checkbox" id="ocr-skip" checked> Skip pages that already have text</label>`;
    },
    onOk: (body, note) => {
      const langs = $$('.ocr-langs input:checked', body).map((i) => i.value);
      if (!langs.length) return note('Choose at least one language'), false;
      const idx = parseRanges($('#ocr-pages', body).value.trim() || 'all', doc.pages.length);
      if (!idx) return note('Pages: use “all” or numbers like 1-3, 5'), false;
      save('ocrLangs', langs);
      return { langs, pageIds: idx.map((i) => doc.pages[i].id), skipText: $('#ocr-skip', body).checked };
    },
  });
}

function rangesOf(doc, ids) {
  const idx = ids.map((id) => doc.pageIndex(id) + 1).sort((a, b) => a - b);
  return idx.join(', ');
}

export async function insertPdfDialog(name, count) {
  return modal({
    title: `Insert pages from “${name}”`,
    ok: 'Insert',
    build: (body) => {
      body.innerHTML = `<p class="muted">${plural(count, 'page')} in this file.</p><label class="field">Pages to insert<input id="ins-pages" value="all" placeholder="all, or e.g. 1-3, 5"></label>`;
    },
    onOk: (body, note) => {
      const idx = parseRanges($('#ins-pages', body).value || 'all', count);
      if (!idx) return note('Use “all” or page numbers like 1-3, 5'), false;
      return idx;
    },
  });
}

export async function blankPageDialog(defaultSize) {
  return modal({
    title: 'Insert blank pages',
    ok: 'Insert',
    build: (body) => {
      body.innerHTML = `<div class="date-row"><label class="field">Size<select id="bp-size"><option value="same">Same as nearby page</option>${Object.entries(PAGE_SIZES).map(([k, s]) => `<option value="${k}">${s.name}</option>`).join('')}</select></label>
        <label class="field">Orientation<select id="bp-or"><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
        <label class="field">How many<input id="bp-n" type="number" min="1" max="200" value="1"></label></div>`;
    },
    onOk: (body) => {
      const k = $('#bp-size', body).value;
      let { w, h: hh } = k === 'same' ? defaultSize : PAGE_SIZES[k];
      const land = $('#bp-or', body).value === 'landscape';
      if (k !== 'same' && land !== w > hh) [w, hh] = [hh, w];
      if (k === 'same' && land && w < hh) [w, hh] = [hh, w];
      return { w, h: hh, n: Math.max(1, Math.min(200, +$('#bp-n', body).value || 1)) };
    },
  });
}

void h;
void toast;
void canvasToBytes;
