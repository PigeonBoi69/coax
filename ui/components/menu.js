// The one context menu. Items are {label, icon, run}, 'separator', or
// {element} for anything custom.

import { h } from '../lib/dom.js';
import { icon } from './icons.js';

let close = () => {};

export function openMenu({ x, y }, items) {
  close();
  const returnFocus = document.activeElement;
  const menu = h('div', { class: 'menu', role: 'menu' }, items.map((item) => {
    if (item === 'separator') return h('hr', null);
    if (item.element) return item.element;
    return h('button', {
      role: 'menuitem',
      onClick: () => {
        close();
        item.run();
      },
    }, icon(item.icon), item.label);
  }));
  document.body.append(menu);

  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;

  const entries = [...menu.querySelectorAll('[role="menuitem"]')];
  entries[0]?.focus({ preventScroll: true });

  const onKey = (event) => {
    const at = entries.indexOf(document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') close();
    else if (event.key === 'ArrowDown') entries[(at + 1) % entries.length].focus();
    else if (event.key === 'ArrowUp') entries[(at - 1 + entries.length) % entries.length].focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onOutside = (event) => {
    if (!menu.contains(event.target)) close();
  };

  close = () => {
    close = () => {};
    menu.remove();
    removeEventListener('keydown', onKey, true);
    removeEventListener('pointerdown', onOutside, true);
    removeEventListener('wheel', onOutside, true);
    removeEventListener('resize', close);
    removeEventListener('hashchange', close);
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  };
  addEventListener('keydown', onKey, true);
  addEventListener('pointerdown', onOutside, true);
  addEventListener('wheel', onOutside, true);
  addEventListener('resize', close);
  addEventListener('hashchange', close);
}

/** Right-click handler, and the same menu from a "more" button. */
export function withMenu(build) {
  return (event) => {
    event.preventDefault();
    event.stopPropagation();
    const fromKeyboard = event.clientX === 0 && event.clientY === 0;
    const box = event.currentTarget.getBoundingClientRect();
    openMenu(fromKeyboard ? { x: box.left + 24, y: box.bottom } : { x: event.clientX, y: event.clientY }, build());
  };
}
