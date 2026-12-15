// The full-screen "now playing" view.

import { h, replace } from '../lib/dom.js';
import { tintFromArt } from '../lib/colour.js';
import { playbackFormat } from '../lib/format.js';
import { favouriteButton, ratingStars } from './annotate.js';
import { api } from '../data/client.js';
import { activeLine, parseLyrics } from '../player/lyrics.js';
import { settings } from '../settings/settings.js';
import { sleepLabel, SLEEP_MINUTES } from '../player/sleep-timer.js';
import { cover } from './cover.js';
import { devicePicker } from './device-picker.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';
import { iconButton, seekBar, transport } from './transport.js';

export function nowPlaying(app, { onClose, onQueue }) {
  const { player } = app;
  const buttons = transport(player);
  const seek = seekBar(player);
  const art = h('div', { class: 'np-art' });
  const info = h('div', { class: 'np-info' });
  const format = h('span', { class: 'format' });
  const devices = devicePicker(app);
  const lyrics = h('div', { class: 'np-lyrics', hidden: true, 'aria-live': 'off' });
  const lyricsButton = iconButton('lyrics', 'Lyrics', () => showLyrics(lyrics.hidden), { 'aria-pressed': 'false' });
  const sleepBadge = h('span', { class: 'remote-badge', hidden: true });
  const sleepButton = iconButton('moon', 'Sleep timer', (event) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const { sleep } = app;
    const items = SLEEP_MINUTES.map((minutes) => ({ label: `${minutes} minutes`, icon: 'moon', run: () => sleep.startMinutes(minutes) }));
    items.push({ label: 'End of this track', icon: 'moon', run: () => sleep.stopAfterTrack() });
    if (sleep.active) items.push('separator', { label: 'Turn off sleep timer', icon: 'close', run: () => sleep.cancel() });
    openMenu({ x: left, y: Math.max(8, top - items.length * 38 - 8) }, items);
  });
  const visual = h('canvas', { class: 'np-visual', 'aria-hidden': 'true', hidden: true });
  let frame = 0;
  let lyricsFor = null;
  let lyricData = null;
  let lastLine = -2;

  async function loadLyrics() {
    const song = player.song;
    if (!song || lyricsFor === song.id) return;
    lyricsFor = song.id;
    lyricData = null;
    lastLine = -2;
    replace(lyrics, h('p', { class: 'np-lyrics-note' }, 'Looking for lyrics…'));
    let found = null;
    if (Object.hasOwn(app.account.server.extensions, 'songLyrics')) {
      found = await api.get('getLyricsBySongId', { id: song.id }).then(parseLyrics, () => null);
    }
    if (lyricsFor !== song.id) return;
    lyricData = found;
    if (!found) {
      replace(lyrics, h('p', { class: 'np-lyrics-note' }, Object.hasOwn(app.account.server.extensions, 'songLyrics')
        ? 'No lyrics for this song.' : 'This Navidrome server does not offer lyrics.'));
      return;
    }
    replace(lyrics, found.lines.map((line, index) => h('p', {
      class: 'lyric', dataset: { index }, tabindex: found.synced ? '0' : undefined,
      onClick: () => found.synced && player.seek(line.time / 1000),
    }, line.text || '♪')));
    followLyrics(true);
  }

  function followLyrics(jump = false) {
    if (!lyricData?.synced || lyrics.hidden) return;
    const index = activeLine(lyricData.lines, player.position * 1000);
    if (index === lastLine) return;
    lastLine = index;
    for (const line of lyrics.children) line.classList.toggle('is-current', Number(line.dataset.index) === index);
    lyrics.children[index]?.scrollIntoView({ block: 'center', behavior: jump ? 'auto' : 'smooth' });
  }

  function showLyrics(show) {
    lyrics.hidden = !show;
    art.hidden = show;
    lyricsButton.setAttribute('aria-pressed', String(show));
    if (show) loadLyrics();
  }

  /** Bars from the audio, only while this view is open and music is playing. */
  function animate() {
    cancelAnimationFrame(frame);
    const analyser = player.analyser;
    const on = settings.values.visualiser && analyser && !element.hidden && !document.hidden;
    visual.hidden = !on;
    if (!on) return;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const context = visual.getContext('2d');
    const paint = () => {
      const { clientWidth: width, clientHeight: height } = visual;
      if (visual.width !== width * devicePixelRatio) {
        visual.width = width * devicePixelRatio;
        visual.height = height * devicePixelRatio;
      }
      analyser.getByteFrequencyData(bins);
      context.clearRect(0, 0, visual.width, visual.height);
      context.fillStyle = getComputedStyle(element).getPropertyValue('--accent').trim() || '#3ad';
      const bars = 48;
      const slot = visual.width / bars;
      for (let i = 0; i < bars; i++) {
        // The top of the range is mostly empty, so stop short of it.
        const value = bins[Math.floor((i / bars) * bins.length * 0.75)] / 255;
        const barHeight = Math.max(2 * devicePixelRatio, value * visual.height);
        context.fillRect(i * slot + slot * 0.15, visual.height - barHeight, slot * 0.7, barHeight);
      }
      frame = requestAnimationFrame(paint);
    };
    paint();
  }

  function drawSleep() {
    sleepBadge.textContent = sleepLabel(app.sleep);
    sleepBadge.hidden = !app.sleep.active;
    sleepButton.classList.toggle('is-remote', Boolean(app.sleep.active));
  }

  const element = h('div', { class: 'now-playing', role: 'dialog', 'aria-label': 'Now playing', hidden: true },
    h('div', { class: 'np-head' },
      iconButton('down', 'Close', onClose),
      h('span', null, 'Now playing'),
      h('span', { class: 'np-actions' }, lyricsButton, iconButton('queue', 'Queue', onQueue))),
    visual, art, lyrics, info, seek.element, buttons.element,
    h('div', { class: 'np-foot' }, sleepButton, sleepBadge, devices.button, devices.badge, format));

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
    if (!lyrics.hidden) loadLyrics();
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
  const offs = [
    player.on('track', draw), player.on('source', drawFormat), player.on('time', () => followLyrics()),
    app.sleep.on('change', drawSleep), app.sleep.on('tick', drawSleep),
    settings.on('change', (changes) => 'visualiser' in changes && animate()),
  ];
  document.addEventListener('visibilitychange', animate);
  drawSleep();

  return {
    element,
    toggle(show) {
      element.hidden = !show;
      draw();
      animate();
    },
    destroy() {
      removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', animate);
      cancelAnimationFrame(frame);
      offs.forEach((off) => off());
      devices.destroy();
      buttons.destroy();
      seek.destroy();
    },
  };
}
