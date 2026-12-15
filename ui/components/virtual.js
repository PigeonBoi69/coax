// Long lists keep only the rows near the viewport in the document, so a library
// of 50,000 tracks scrolls like a short one.

import { h } from '../lib/dom.js';
import { settings } from '../settings/settings.js';

const OVERSCAN = 6;

export function virtualList({ scroller, count, rowHeight, render }) {
  const element = h('div', { class: 'vlist' });
  const rows = new Map();
  let total = count;
  let height = rowHeight;
  let frame = 0;

  function drop(index) {
    const row = rows.get(index);
    // Stop loading artwork for rows that have scrolled away.
    for (const image of row.querySelectorAll('img')) image.src = '';
    row.remove();
    rows.delete(index);
  }

  function draw() {
    frame = 0;
    if (!element.isConnected) return;
    element.style.height = `${total * height}px`;
    const above = scroller.getBoundingClientRect().top - element.getBoundingClientRect().top;
    const first = Math.max(0, Math.floor(above / height) - OVERSCAN);
    const last = Math.min(total - 1, Math.ceil((above + scroller.clientHeight) / height) + OVERSCAN);

    for (const index of [...rows.keys()]) {
      if (index < first || index > last) drop(index);
    }
    for (let index = first; index <= last; index++) {
      if (rows.has(index)) continue;
      const row = h('div', { class: 'vrow', style: { top: `${index * height}px`, height: `${height}px` } }, render(index));
      rows.set(index, row);
      // Keep document order, so Tab moves down the list.
      const next = [...rows.keys()].filter((i) => i > index).sort((a, b) => a - b)[0];
      element.insertBefore(row, rows.get(next) ?? null);
    }
  }

  const schedule = () => {
    frame ||= requestAnimationFrame(draw);
  };
  scroller.addEventListener('scroll', schedule, { passive: true });
  const observer = new ResizeObserver(schedule);
  observer.observe(scroller);

  return {
    element,
    draw,
    /** Re-renders every visible row, after the data behind them changed. */
    refresh(nextCount = total, nextHeight = height) {
      total = nextCount;
      height = nextHeight;
      for (const index of [...rows.keys()]) drop(index);
      draw();
    },
    destroy() {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      observer.disconnect();
    },
  };
}

const MIN_CARD = { comfortable: { wide: 164, narrow: 132 }, compact: { wide: 128, narrow: 100 } };
const LIST_ROW = { comfortable: 62, compact: 46 };
const TEXT_HEIGHT = 48;
const ROW_GAP = 22;

/** A grid of square cards, virtualised a row at a time. */
export function virtualGrid({ scroller, count, render }) {
  let total = count;
  let columns = 1;

  const measure = () => {
    const narrow = matchMedia('(max-width: 760px)').matches;
    const pad = narrow ? 14 : 24;
    const gap = narrow ? 12 : 16;
    const inner = scroller.clientWidth - pad * 2;
    const min = MIN_CARD[settings.values.density][narrow ? 'narrow' : 'wide'];
    columns = Math.max(1, Math.floor((inner + gap) / (min + gap)));
    const card = (inner - gap * (columns - 1)) / columns;
    return { rows: Math.ceil(total / columns), rowHeight: Math.round(card) + TEXT_HEIGHT + ROW_GAP };
  };

  let size = measure();
  const list = virtualList({
    scroller,
    count: size.rows,
    rowHeight: size.rowHeight,
    render(row) {
      const cells = [];
      for (let i = row * columns; i < Math.min(total, (row + 1) * columns); i++) cells.push(render(i));
      return h('div', { class: 'vgrid-row', style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } }, cells);
    },
  });

  let width = scroller.clientWidth;
  const observer = new ResizeObserver(() => {
    if (scroller.clientWidth === width) return;
    width = scroller.clientWidth;
    size = measure();
    list.refresh(size.rows, size.rowHeight);
  });
  observer.observe(scroller);

  return {
    element: list.element,
    draw: list.draw,
    refresh(nextCount = total) {
      total = nextCount;
      size = measure();
      list.refresh(size.rows, size.rowHeight);
    },
    destroy() {
      observer.disconnect();
      list.destroy();
    },
  };
}

/** Albums or artists, as a grid or a list according to the layout setting. */
export function collection({ scroller, count, render }) {
  if (settings.values.layout !== 'list') return virtualGrid({ scroller, count, render });
  const list = virtualList({ scroller, count, rowHeight: LIST_ROW[settings.values.density], render });
  return { ...list, refresh: (next = count) => list.refresh(next) };
}
