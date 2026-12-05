// Small popup menus.
import { icon } from './icons.js';
import { esc } from './util.js';

let open = null;

export function closeMenu() {
  if (!open) return;
  open.remove();
  open = null;
  document.removeEventListener('mousedown', onOutside, true);
  window.removeEventListener('keydown', onKey, true);
}
function onOutside(e) {
  if (open && !open.contains(e.target)) closeMenu();
}
function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeMenu();
  }
}

/**
 * Shows a menu under `anchor` (an element, or {x, y} for context menus).
 * items: [{ label, icon?, sub?, run, disabled?, danger?, checked? }] or 'sep' or { head: 'Title' }.
 */
export function showMenu(anchor, items, { dark = false, align = 'left' } = {}) {
  closeMenu();
  const el = document.createElement('div');
  el.className = `menu${dark ? ' dark' : ''}`;
  el.setAttribute('role', 'menu');
  el.innerHTML = items
    .map((it, i) => {
      if (it === 'sep') return '<div class="menu-sep" role="separator"></div>';
      if (it.head) return `<div class="menu-head">${esc(it.head)}</div>`;
      const ic = it.checked !== undefined ? (it.checked ? icon('check', 16) : '<span class="menu-gap"></span>') : it.icon ? icon(it.icon, 16) : '<span class="menu-gap"></span>';
      return `<button role="menuitem" data-i="${i}"${it.disabled ? ' disabled' : ''} class="${it.danger ? 'danger' : ''}">${ic}<span>${esc(it.label)}</span>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`;
    })
    .join('');
  document.body.appendChild(el);
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  let left = align === 'right' ? r.right - w : r.left;
  left = Math.min(left, window.innerWidth - w - 8);
  let top = r.bottom + (anchor instanceof Element ? 6 : 0);
  if (top + hgt > window.innerHeight - 8) top = Math.max(8, (anchor instanceof Element ? r.top - 6 : r.top) - hgt);
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${top}px`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || b.disabled) return;
    const item = items[+b.dataset.i];
    closeMenu();
    item.run();
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  open = el;
  window.addEventListener('keydown', onKey, true);
  setTimeout(() => document.addEventListener('mousedown', onOutside, true));
  el.querySelector('button:not([disabled])')?.focus();
}
