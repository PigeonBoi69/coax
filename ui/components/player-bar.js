import { h, replace } from '../lib/dom.js';
import { tintFromArt } from '../lib/colour.js';
import { playbackFormat } from '../lib/format.js';
import { songMenu } from './actions.js';
import { favouriteButton } from './annotate.js';
import { cover } from './cover.js';
import { devicePicker } from './device-picker.js';
import { icon } from './icons.js';
import { withMenu } from './menu.js';
import { fill, iconButton, seekBar, transport } from './transport.js';

export function playerBar(app, { onToggleQueue, onExpand }) {
  const { player } = app;
  const buttons = transport(player);
  const seek = seekBar(player);

  const now = h('div', {
    class: 'now',
    // On a phone the whole mini player opens the full-screen view.
    onClick: (event) => {
      if (matchMedia('(max-width: 760px)').matches && player.song && !event.target.closest('button')) {
        event.preventDefault();
        onExpand();
      }
    },
  });
  const format = h('span', { class: 'format', hidden: true });
  const mute = iconButton('volume', 'Mute', () => player.toggleMute());
  mute.classList.add('mute-btn');
  const volume = h('input', {
    class: 'range', type: 'range', min: '0', max: '1', step: '0.01', 'aria-label': 'Volume',
    onInput: () => player.setVolume(Number(volume.value)),
  });
  const expand = iconButton('expand', 'Now playing', onExpand);
  expand.classList.add('expand-btn');
  const queue = iconButton('queue', 'Queue', onToggleQueue);
  const devices = devicePicker(app);

  const element = h('footer', { class: 'player' },
    now,
    h('div', { class: 'transport' }, buttons.element, seek.element),
    h('div', { class: 'output' }, devices.badge, format, mute, volume, devices.button, expand, queue));

  function drawFormat() {
    const { song } = player;
    const info = song && playbackFormat(song, player.converted);
    format.hidden = !info?.text;
    if (!info) return;
    format.textContent = info.text;
    format.title = info.title;
    format.className = `format is-${info.kind}`;
  }

  function drawTrack() {
    const { song } = player;
    expand.disabled = !song;
    if (!song) {
      replace(now);
      element.style.removeProperty('--art');
      document.title = 'Coax';
    } else {
      const art = cover(song.coverArt, 96);
      replace(now,
        h('a', { href: `#/album/${encodeURIComponent(song.albumId)}`, 'aria-label': `Go to ${song.album}` }, art),
        h('div', { class: 'now-text', onContextmenu: withMenu(() => songMenu(app, song)) },
          h('span', { class: 'now-title truncate', title: song.title }, song.title),
          h('a', { class: 'now-artist truncate', href: `#/artist/${encodeURIComponent(song.artistId)}` }, song.artist)),
        favouriteButton(song));
      tintFromArt(element, art);
      document.title = `${song.title} · ${song.artist} — Coax`;
    }
    drawFormat();
  }

  function drawVolume() {
    const value = player.muted ? 0 : player.volume;
    volume.value = String(value);
    fill(volume, value, 1);
    replace(mute, icon(value ? 'volume' : 'muted'));
  }

  const offs = [
    player.on('track', drawTrack),
    player.on('source', drawFormat),
    player.on('queue', () => {
      if (!player.song) drawTrack();
    }),
    player.on('volume', drawVolume),
  ];
  drawTrack();
  drawVolume();

  return {
    element,
    queueButton: queue,
    destroy() {
      offs.forEach((off) => off());
      devices.destroy();
      buttons.destroy();
      seek.destroy();
    },
  };
}
