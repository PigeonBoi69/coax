// The sidebar's right edge: drag it (or use the arrow keys) to make the sidebar
// wider or narrower. The width belongs to this screen, so it stays in this
// browser rather than on the account.

import { h } from '../lib/dom.js';

const KEY = 'coax.sidebarWidth';
export const MIN_WIDTH = 190;
export const MAX_WIDTH = 360;
const STEP = 16;

const clamp = (width) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));

export function sidebarResize() {
  let chosen = Number(localStorage.getItem(KEY)) || 0;

  const handle = h('div', {
    class: 'side-resize',
    role: 'separator',
    tabindex: '0',
    'aria-label': 'Sidebar width',
    'aria-orientation': 'vertical',
    'aria-valuemin': String(MIN_WIDTH),
    'aria-valuemax': String(MAX_WIDTH),
    title: 'Drag to resize. Double-click to reset.',
  });

  function apply(width) {
    chosen = width ? clamp(width) : 0;
    const root = document.documentElement.style;
    if (chosen) root.setProperty('--sidebar-chosen', `${chosen}px`);
    else root.removeProperty('--sidebar-chosen');
    if (chosen) handle.setAttribute('aria-valuenow', String(chosen));
    else handle.removeAttribute('aria-valuenow');
  }

  function save() {
    if (chosen) localStorage.setItem(KEY, String(chosen));
    else localStorage.removeItem(KEY);
  }

  const current = () => handle.parentElement.getBoundingClientRect().width;

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('is-dragging');
    const left = handle.parentElement.getBoundingClientRect().left;
    const move = (e) => apply(e.clientX - left);
    const end = () => {
      handle.classList.remove('is-dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', end);
      save();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', end);
  });
  handle.addEventListener('dblclick', () => {
    apply(0);
    save();
  });
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    apply(current() + (event.key === 'ArrowLeft' ? -STEP : STEP));
    save();
  });

  apply(chosen);
  return handle;
}
