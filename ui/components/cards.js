import { library } from '../data/library.js';
import { h } from '../lib/dom.js';
import { count, duration } from '../lib/format.js';
import { albumMenu, artistMenu } from './actions.js';
import { cover } from './cover.js';
import { icon } from './icons.js';
import { withMenu } from './menu.js';
import { report } from './toast.js';

export function albumCard(app, album, { subtitle = 'artist' } = {}) {
  const href = `#/album/${encodeURIComponent(album.id)}`;
  return h('div', { class: 'card', onContextmenu: withMenu(() => albumMenu(app, album)) },
    h('div', { class: 'card-art' },
      h('a', { href, tabindex: '-1', 'aria-hidden': 'true' }, cover(album.coverArt, 300)),
      h('button', {
        class: 'card-play',
        'aria-label': `Play ${album.name}`,
        onClick: () => report(library.album(album.id).then((full) => app.player.playSongs(full.song))),
      }, icon('play'))),
    h('a', { href, class: 'card-title truncate', title: album.name }, album.name),
    subtitle === 'year'
      ? h('span', { class: 'card-sub' }, [album.year, count(album.songCount ?? 0, 'track')].filter(Boolean).join(' · '))
      : h('a', { class: 'card-sub truncate', href: `#/artist/${encodeURIComponent(album.artistId)}` }, album.artist));
}

export function artistCard(app, artist) {
  const href = `#/artist/${encodeURIComponent(artist.id)}`;
  return h('div', { class: 'card', onContextmenu: withMenu(() => artistMenu(app, artist)) },
    h('a', { href, class: 'card-art', tabindex: '-1', 'aria-hidden': 'true' },
      cover(artist.coverArt, 300, { round: true, initialsOf: artist.name })),
    h('a', { href, class: 'card-title truncate', title: artist.name }, artist.name),
    h('span', { class: 'card-sub' }, count(artist.albumCount ?? 0, 'album')));
}

export function albumRow(app, album) {
  const href = `#/album/${encodeURIComponent(album.id)}`;
  return h('div', { class: 'media-row', onContextmenu: withMenu(() => albumMenu(app, album)) },
    h('a', { href, tabindex: '-1', 'aria-hidden': 'true' }, cover(album.coverArt, 96)),
    h('div', { class: 'media-text' },
      h('a', { href, class: 'card-title truncate' }, album.name),
      h('a', { class: 'card-sub truncate', href: `#/artist/${encodeURIComponent(album.artistId)}` }, album.artist)),
    h('span', { class: 'media-year' }, album.year || ''),
    h('span', { class: 'media-count' }, count(album.songCount ?? 0, 'track')),
    h('span', { class: 'media-time' }, duration(album.duration)),
    h('button', {
      class: 'icon-btn',
      'aria-label': `Play ${album.name}`,
      onClick: () => report(library.album(album.id).then((full) => app.player.playSongs(full.song))),
    }, icon('play')));
}

export function artistRow(app, artist) {
  const href = `#/artist/${encodeURIComponent(artist.id)}`;
  return h('div', { class: 'media-row', onContextmenu: withMenu(() => artistMenu(app, artist)) },
    h('a', { href, tabindex: '-1', 'aria-hidden': 'true' }, cover(artist.coverArt, 96, { round: true, initialsOf: artist.name })),
    h('div', { class: 'media-text' }, h('a', { href, class: 'card-title truncate' }, artist.name)),
    h('span', { class: 'media-count' }, count(artist.albumCount ?? 0, 'album')));
}
