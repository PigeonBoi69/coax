// Play controls and the seek bar, shared by the player bar and the full-screen view.

import { h, replace } from '../lib/dom.js';
import { time } from '../lib/format.js';
import { icon } from './icons.js';

const REPEAT_LABEL = { off: 'Repeat is off', all: 'Repeating the queue', one: 'Repeating this track' };

export const iconButton = (name, label, onClick, extra = {}) =>
  h('button', { class: 'icon-btn', 'aria-label': label, title: label, onClick, ...extra }, icon(name));

export const fill = (input, value, max) => input.style.setProperty('--fill', `${max ? (value / max) * 100 : 0}%`);

export function transport(player) {
  const shuffle = iconButton('shuffle', 'Shuffle', () => player.toggleShuffle());
  const previous = iconButton('prev', 'Previous', () => player.previous(), { class: 'icon-btn prev-btn' });
  const play = h('button', { class: 'play-btn', onClick: () => player.toggle() });
  const next = iconButton('next', 'Next', () => player.next(), { class: 'icon-btn next-btn' });
  const repeat = iconButton('repeat', REPEAT_LABEL.off, () => player.cycleRepeat());
  shuffle.classList.add('shuffle-btn');
  repeat.classList.add('repeat-btn');

  function drawState() {
    play.classList.toggle('is-loading', player.loading);
    replace(play, icon(player.loading ? 'spinner' : player.playing ? 'pause' : 'play'));
    const label = player.playing ? 'Pause' : 'Play';
    play.setAttribute('aria-label', label);
    play.title = label;
    play.disabled = !player.canStart;
    for (const control of [shuffle, previous, next, repeat]) control.disabled = !player.song;
  }

  function drawModes() {
    shuffle.setAttribute('aria-pressed', String(player.queue.shuffled));
    const mode = player.queue.repeat;
    repeat.setAttribute('aria-pressed', String(mode !== 'off'));
    repeat.setAttribute('aria-label', REPEAT_LABEL[mode]);
    repeat.title = REPEAT_LABEL[mode];
    replace(repeat, icon('repeat'), mode === 'one' ? h('sup', null, '1') : null);
  }

  const offs = [
    player.on('state', drawState),
    player.on('track', drawState),
    player.on('queue', () => {
      drawModes();
      drawState();
    }),
  ];
  drawState();
  drawModes();

  return {
    element: h('div', { class: 'transport-buttons' }, shuffle, previous, play, next, repeat),
    destroy: () => offs.forEach((off) => off()),
  };
}

export function seekBar(player) {
  let scrubbing = false;
  const elapsed = h('span', null, '0:00');
  const total = h('span', null, '0:00');
  const seek = h('input', {
    class: 'range', type: 'range', min: '0', step: '1', value: '0', 'aria-label': 'Seek',
    onInput: () => {
      scrubbing = true;
      elapsed.textContent = time(Number(seek.value));
      fill(seek, Number(seek.value), Number(seek.max));
    },
    onChange: () => {
      scrubbing = false;
      player.seek(Number(seek.value));
    },
  });
  const element = h('div', { class: 'seek' }, elapsed, seek, total);

  function draw() {
    const duration = player.duration;
    seek.disabled = !player.song;
    total.textContent = time(duration);
    if (scrubbing) return;
    seek.max = String(Math.floor(duration));
    seek.value = String(Math.floor(player.position));
    elapsed.textContent = time(player.position);
    fill(seek, player.position, duration);
    // Phones show this as a hairline along the top of the mini player.
    element.style.setProperty('--progress', `${duration ? (player.position / duration) * 100 : 0}%`);
  }

  const offs = [player.on('time', draw), player.on('track', draw), player.on('source', draw)];
  draw();

  return { element, destroy: () => offs.forEach((off) => off()) };
}
