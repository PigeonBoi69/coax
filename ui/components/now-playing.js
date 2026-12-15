// The full-screen "now playing" view.

import { h, replace } from '../lib/dom.js';
import { tintFromArt } from '../lib/colour.js';
import { playbackFormat } from '../lib/format.js';
import { favouriteButton, ratingStars } from './annotate.js';
import { cover } from './cover.js';
import { iconButton, seekBar, transport } from './transport.js';

export function nowPlaying(app, { onClose, onQueue }) {
  const { player } = app;
  const buttons = transport(player);
  const seek = seekBar(player);
  const art = h('div', { class: 'np-art' });
  const info = h('div', { class: 'np-info' });
  const format = h('span', { class: 'format' });

  const element = h('div', { class: 'now-playing', role: 'dialog', 'aria-label': 'Now playing', hidden: true },
    h('div', { class: 'np-head' },
      iconButton('down', 'Close', onClose),
      h('span', null, 'Now playing'),
      iconButton('queue', 'Queue', onQueue)),
    art, info, seek.element, buttons.element,
    h('div', { class: 'np-foot' }, format));

  function draw() {
    if (element.hidden) return;
    const { song } = player;
    if (!song) return onClose();
    const picture = cover(song.coverArt, 600);
    replace(art, picture);
    tintFromArt(element, picture);
    replace(info,
      h('div', { class: 'np-text' },
        h('h2', null, song.title),
        h('a', { href: `#/artist/${encodeURIComponent(song.artistId)}`, onClick: onClose }, song.artist),
        h('a', { class: 'faint', href: `#/album/${encodeURIComponent(song.albumId)}`, onClick: onClose }, song.album)),
      h('div', { class: 'np-rate' }, favouriteButton(song), ratingStars(song)));
    drawFormat();
  }

  function drawFormat() {
    if (element.hidden || !player.song) return;
    const details = playbackFormat(player.song, player.converted);
    format.textContent = details.text;
    format.className = `format is-${details.kind}`;
  }

  const onKey = (event) => {
    if (event.key === 'Escape' && !element.hidden) onClose();
  };
  addEventListener('keydown', onKey);
  const offs = [player.on('track', draw), player.on('source', drawFormat)];

  return {
    element,
    toggle(show) {
      element.hidden = !show;
      draw();
    },
    destroy() {
      removeEventListener('keydown', onKey);
      offs.forEach((off) => off());
      buttons.destroy();
      seek.destroy();
    },
  };
}
