export const api = window.pdfbot;

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

const fmtShort = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const fmtNum = new Intl.NumberFormat();
export const num = (n) => fmtNum.format(n || 0);

/** "Today 14:05", "Yesterday", "3 Dec 2026". */
export function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return '';
  const today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return `Today ${fmtTime.format(d)}`;
  if (days === 1) return 'Yesterday';
  return fmtShort.format(d);
}

export function formatBytes(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) {
    b /= 1024;
    i++;
  }
  return `${b.toFixed(i < 2 ? 0 : 1)} ${u[i]}`;
}

export function plural(n, one, many = one + 's') {
  return `${num(n)} ${n === 1 ? one : many}`;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function store(key, fallback) {
  try {
    const v = localStorage.getItem('pdfb.' + key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    localStorage.setItem('pdfb.' + key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

let toastTimer;
export function toast(msg, { action = null, ms = 2800 } = {}) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = h(`<button class="toast-act">${esc(action.label)}</button>`);
    b.onclick = () => {
      el.hidden = true;
      action.run();
    };
    el.appendChild(b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), action ? Math.max(ms, 5000) : ms);
}

/** Busy overlay for long jobs (saving, merging, compressing). */
export async function busy(label, fn, { cancel = false } = {}) {
  const el = $('#busy');
  $('#busy-label').textContent = label;
  const bar = $('#busy-bar');
  bar.style.width = '0%';
  bar.parentElement.classList.add('indeterminate');
  let cancelled = false;
  $('#busy-foot').hidden = !cancel;
  $('#busy-note').textContent = '';
  const stop = $('#busy-cancel');
  stop.disabled = false;
  stop.onclick = () => {
    cancelled = true;
    stop.disabled = true;
    $('#busy-note').textContent = 'Stopping…';
  };
  const t = setTimeout(() => (el.hidden = false), 150);
  const progress = (done, total, note) => {
    bar.parentElement.classList.remove('indeterminate');
    bar.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
    if (note !== undefined && !cancelled) $('#busy-note').textContent = note;
  };
  try {
    return await fn(progress, () => cancelled);
  } finally {
    clearTimeout(t);
    el.hidden = true;
  }
}

/**
 * Small modal that asks for one value.
 * @returns {Promise<string|null>}
 */
export function ask({ title, label, placeholder = '', value = '', ok = 'Save', type = 'text', hint = '' }) {
  return new Promise((resolve) => {
    const dlg = $('#ask');
    $('#ask-title').textContent = title;
    $('#ask-label').textContent = label;
    $('#ask-hint').textContent = hint;
    $('#ask-hint').hidden = !hint;
    const input = $('#ask-input');
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    $('#ask-ok').textContent = ok;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      dlg.close();
      resolve(v);
    };
    $('#ask-form').onsubmit = (e) => {
      e.preventDefault();
      const v = type === 'password' ? input.value : input.value.trim();
      done(v || (type === 'password' ? '' : null));
    };
    $('#ask-cancel').onclick = () => done(null);
    dlg.onclose = () => done(null);
    dlg.showModal();
    input.select();
  });
}

export function confirmBox({ title, message, ok = 'OK', danger = false, cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    const dlg = $('#confirm');
    $('#confirm-title').textContent = title;
    $('#confirm-msg').textContent = message;
    const okBtn = $('#confirm-ok');
    okBtn.textContent = ok;
    okBtn.classList.toggle('danger', danger);
    $('#confirm-cancel').textContent = cancel;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      dlg.close();
      resolve(v);
    };
    okBtn.onclick = () => done(true);
    $('#confirm-cancel').onclick = () => done(false);
    dlg.onclose = () => done(false);
    dlg.showModal();
  });
}

/** What the free version includes and whether it applies here (see src/main/plus.js). */
export const plus = { full: true, on: false, free: {}, url: '' };
export const loadPlus = async () => Object.assign(plus, await api.plus());

/**
 * Something that belongs to Plus. With `part` the free version can do a part of it, offered as a button.
 * @returns {Promise<'part'|null>}
 */
export async function plusBox({ title, message, part = null }) {
  const r = await modal({
    title, ok: 'See BoniPDF Plus', cancel: 'Not now',
    build: (body, close) => {
      body.innerHTML = `<p class="pp-hint">${esc(message)} Paid once, no subscription.</p><p class="pp-hint">If you already have a key, enter it in Settings.</p>
        ${part ? `<div><button type="button" class="btn-outline" id="plus-part">${esc(part)}</button></div>` : ''}`;
      if (part) $('#plus-part', body).onclick = () => close('part');
    },
  });
  if (r === true) api.openUrl(plus.url);
  return r === 'part' ? 'part' : null;
}

/**
 * A modal built from markup. `build(body, close)` fills it; resolves with what close() got.
 */
export function modal({ title, wide = false, build, ok = 'OK', cancel = 'Cancel', onOk = null, danger = false }) {
  return new Promise((resolve) => {
    const dlg = h(`<dialog class="dialog${wide ? ' wide' : ''}"><form method="dialog" class="dlg-form"><h2></h2><div class="dlg-body"></div><div class="dialog-actions"><span class="grow dlg-note muted small"></span>${cancel ? '<button type="button" class="btn-outline dlg-cancel"></button>' : ''}<button type="submit" class="btn-primary dlg-ok"></button></div></form></dialog>`);
    $('h2', dlg).textContent = title;
    $('.dlg-ok', dlg).textContent = ok;
    $('.dlg-ok', dlg).classList.toggle('danger', danger);
    if (cancel) $('.dlg-cancel', dlg).textContent = cancel;
    document.body.appendChild(dlg);
    let settled = false;
    const close = (v) => {
      if (settled) return;
      settled = true;
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    const body = $('.dlg-body', dlg);
    const note = (t) => ($('.dlg-note', dlg).textContent = t || '');
    build(body, close, note);
    $('form', dlg).onsubmit = async (e) => {
      e.preventDefault();
      if (!onOk) return close(true);
      const r = await onOk(body, note);
      if (r !== undefined && r !== false) close(r);
    };
    if (cancel) $('.dlg-cancel', dlg).onclick = () => close(null);
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    dlg.showModal();
    const first = body.querySelector('input:not([type=hidden]):not([type=color]), select, textarea');
    first?.focus();
  });
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Reads a File/Blob as Uint8Array. */
export async function fileBytes(f) {
  return new Uint8Array(await f.arrayBuffer());
}

export function baseName(name) {
  return String(name || 'document').replace(/\.[a-z0-9]{1,5}$/i, '');
}

export const isMac = navigator.platform.startsWith('Mac');
