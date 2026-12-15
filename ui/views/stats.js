import { h, replace } from '../lib/dom.js';
import { listeningTime, computeStats, PERIODS } from '../lib/stats.js';
import { notice, viewHead } from './shared.js';

let chosen = 'month';

export function stats(app, el) {
  const { history } = app;
  const body = h('div', { class: 'stats' });
  const pick = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Period' });
  const clear = h('button', {
    class: 'btn',
    onClick: () => {
      if (!confirm('Delete the listening history kept on this device? Your Navidrome play counts are not touched.')) return;
      history.clear();
      draw();
    },
  }, 'Clear history');
  el.append(viewHead('Listening', clear), h('div', { class: 'view-pad' }, pick, body));

  const tile = (value, label) => h('div', { class: 'stat-tile' }, h('strong', null, value), h('span', null, label));
  const ranked = (title, rows, link) => h('section', { class: 'stat-list' }, h('h2', null, title),
    rows.length ? h('ol', null, rows.map((row) => h('li', null,
      h('a', { href: link(row) }, row.name), row.artist && h('span', { class: 'faint' }, row.artist),
      h('small', null, `${row.plays} ${row.plays === 1 ? 'play' : 'plays'}`)))) : h('p', { class: 'faint' }, 'Nothing yet.'));
  const bars = (values, labelFor, className) => {
    const max = Math.max(1, ...values);
    return h('div', { class: `bars ${className}`, role: 'img', 'aria-label': 'Plays over time' },
      values.map((value, index) => h('i', { style: { height: `${Math.max(2, (value / max) * 100)}%` }, title: `${labelFor(index)}: ${value}` })));
  };

  function draw() {
    for (const button of pick.children) button.setAttribute('aria-checked', String(button.dataset.period === chosen));
    const data = computeStats(history.items, { period: chosen });
    if (!history.items.length) {
      replace(body, notice('Nothing played yet', 'What you listen to on this device shows up here, once a song has counted as played.'));
      return;
    }
    replace(body,
      h('div', { class: 'stat-tiles' },
        tile(data.plays.toLocaleString(), 'plays'), tile(listeningTime(data.seconds), 'listening'),
        tile(data.uniqueSongs.toLocaleString(), 'different songs'), tile(data.activeDays.toLocaleString(), 'days with music')),
      h('section', null, h('h2', null, 'Plays per day'), bars(data.daily.map((d) => d.plays), (i) => data.daily[i].date.toLocaleDateString(), 'daily')),
      h('section', null, h('h2', null, 'Time of day'), bars(data.perHour, (i) => `${i}:00`, 'hourly'),
        h('div', { class: 'bar-axis' }, h('span', null, '0:00'), h('span', null, '12:00'), h('span', null, '23:00'))),
      h('div', { class: 'stat-columns' },
        ranked('Top artists', data.topArtists, (r) => (r.id ? `#/artist/${encodeURIComponent(r.id)}` : '#/artists')),
        ranked('Top albums', data.topAlbums, (r) => (r.id ? `#/album/${encodeURIComponent(r.id)}` : '#/albums')),
        ranked('Top songs', data.topSongs, (r) => (r.albumId ? `#/album/${encodeURIComponent(r.albumId)}` : '#/tracks'))));
  }

  for (const [key, { label }] of Object.entries(PERIODS)) {
    pick.append(h('button', {
      type: 'button', role: 'radio', dataset: { period: key },
      onClick: () => {
        chosen = key;
        draw();
      },
    }, label));
  }
  draw();
}
