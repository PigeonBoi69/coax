import { h } from '../lib/dom.js';
import { songMenu } from './actions.js';
import { cover } from './cover.js';
import { icon } from './icons.js';
import { withMenu } from './menu.js';
import { saveQueue } from './playlist-actions.js';
import { virtualList } from './virtual.js';

const ROW = 48;

export function queuePanel(app, { onClose }) {
  const { player } = app;
  const scroller = h('div', { class: 'queue-list' });
  let dragging = null;

  const clearMarks = () => scroller.querySelector('.is-drop-before')?.classList.remove('is-drop-before');

  function row(index) {
    const { song } = player.queue.items[index];
    const current = index === player.queue.index;
    const element = h('div', {
      class: `queue-row${current ? ' is-current' : ''}${index < player.queue.index ? ' is-played' : ''}`,
      draggable: 'true',
      tabindex: '0',
      onDblclick: () => player.jump(index),
      onKeydown: (event) => {
        if (event.key === 'Enter') player.jump(index);
        if (event.key === 'Delete' || event.key === 'Backspace') player.remove(index);
        // Alt+arrows reorder without a mouse.
        if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault();
          const to = index + (event.key === 'ArrowUp' ? -1 : 1);
          if (to >= 0 && to < player.queue.length) {
            player.move(index, to);
            scroller.querySelectorAll('.queue-row').forEach((r) => Number(r.dataset.index) === to && r.focus());
          }
        }
      },
      dataset: { index },
      onContextmenu: withMenu(() => [
        { label: 'Remove from queue', icon: 'close', run: () => player.remove(index) },
        ...songMenu(app, song, { play: () => player.jump(index) }),
      ]),
      onDragstart: (event) => {
        dragging = index;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', song.title);
      },
      onDragover: (event) => {
        if (dragging === null) return;
        event.preventDefault();
        clearMarks();
        element.classList.add('is-drop-before');
      },
      onDrop: (event) => {
        event.preventDefault();
        if (dragging === null) return;
        // Dropping "before row N": removing an earlier row shifts N down by one.
        player.move(dragging, dragging < index ? index - 1 : index);
        dragging = null;
      },
      onDragend: () => {
        dragging = null;
        clearMarks();
      },
    },
    cover(song.coverArt, 96),
    h('div', { class: 'queue-text' },
      h('span', { class: 'queue-title truncate' }, song.title),
      h('span', { class: 'queue-artist truncate' }, song.artist)),
    song.autoplayed && h('span', { class: 'queue-auto', title: 'Added by autoplay' }, 'autoplay'),
    h('button', { class: 'icon-btn', 'aria-label': `Remove ${song.title}`, onClick: () => player.remove(index) }, icon('close')));
    return element;
  }

  const list = virtualList({ scroller, count: player.queue.length, rowHeight: ROW, render: row });
  const empty = h('p', { class: 'notice' }, 'Nothing queued. Right-click anything and choose Add to queue.');
  // A drop below the last row moves the track to the end.
  scroller.addEventListener('dragover', (event) => dragging !== null && event.preventDefault());
  scroller.addEventListener('drop', (event) => {
    if (dragging === null || event.defaultPrevented) return;
    player.move(dragging, player.queue.length - 1);
    dragging = null;
  });
  scroller.append(list.element, empty);

  const element = h('aside', { class: 'queue', 'aria-label': 'Queue', hidden: true },
    h('div', { class: 'queue-head' },
      h('h2', null, 'Queue'),
      h('button', { class: 'icon-btn', 'aria-label': 'Save as playlist', title: 'Save as playlist', onClick: () => player.queue.length && saveQueue(app) }, icon('save')),
      h('button', { class: 'icon-btn', 'aria-label': 'Clear queue', title: 'Clear queue', onClick: () => player.clear() }, icon('trash')),
      h('button', { class: 'icon-btn', 'aria-label': 'Close queue', onClick: onClose }, icon('close'))),
    scroller);

  function draw() {
    if (element.hidden) return;
    empty.hidden = player.queue.length > 0;
    list.refresh(player.queue.length);
  }

  const off = player.on('queue', draw);

  return {
    element,
    toggle(show = element.hidden) {
      element.hidden = !show;
      if (!show) return;
      draw();
      // Open at the track that is playing.
      scroller.scrollTop = Math.max(0, (player.queue.index - 2) * ROW);
    },
    destroy() {
      off();
      list.destroy();
    },
  };
}
