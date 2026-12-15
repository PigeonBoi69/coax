// A titled row of cards that scrolls sideways, with arrow buttons for anyone
// whose mouse has no horizontal wheel.

import { h } from '../lib/dom.js';
import { icon } from './icons.js';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function shelf({ title, items, seeAll, empty }) {
  if (!items.length) {
    if (!empty) return null;
    return h('section', { class: 'shelf' },
      h('div', { class: 'shelf-head' }, h('h2', null, title)),
      empty && h('p', { class: 'shelf-empty' }, empty));
  }

  const row = h('div', { class: 'shelf-row' }, items);
  const step = (direction) => () => row.scrollBy({
    left: direction * Math.max(160, Math.round(row.clientWidth * 0.85)),
    behavior: reduceMotion() ? 'auto' : 'smooth',
  });
  const back = h('button', { class: 'icon-btn', 'aria-label': `Scroll ${title} back`, onClick: step(-1) }, icon('chevronLeft'));
  const forward = h('button', { class: 'icon-btn', 'aria-label': `Scroll ${title} forward`, onClick: step(1) }, icon('chevron'));
  const nav = h('div', { class: 'shelf-nav' }, back, forward);

  function update() {
    const room = row.scrollWidth - row.clientWidth;
    nav.hidden = room <= 1;
    back.disabled = row.scrollLeft <= 1;
    forward.disabled = row.scrollLeft >= room - 1;
  }
  row.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(row);

  return h('section', { class: 'shelf' },
    h('div', { class: 'shelf-head' },
      h('h2', null, title),
      seeAll && h('a', { href: seeAll }, 'See all'),
      nav),
    row);
}
