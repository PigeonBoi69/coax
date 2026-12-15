// The track table used by every screen that lists songs.

import { h } from '../lib/dom.js';
import { time } from '../lib/format.js';
import { settings } from '../settings/settings.js';
import { songMenu } from './actions.js';
import { favouriteButton, ratingStars } from './annotate.js';
import { icon } from './icons.js';
import { openMenu, withMenu } from './menu.js';
import { virtualList } from './virtual.js';

export const rowHeight = () => (settings.values.density === 'compact' ? 34 : 46);

const artistLink = (song) => song.artistId
  ? h('a', { class: 'track-artist truncate', href: `#/artist/${encodeURIComponent(song.artistId)}` }, song.artist)
  : h('span', { class: 'track-artist truncate' }, song.artist);

/**
 * @param {object} options
 * @param {Array} [options.extra]  more menu entries, from the list the song is in
 * @param {object} [options.attrs]  more attributes and handlers for the row
 */
export function trackRow(app, song, { number, play, showAlbum, extra, attrs }) {
  const menu = () => songMenu(app, song, { play, extra });
  const current = app.player.song?.id === song.id;
  const row = h('div', {
    class: `track-row${current ? ' is-current' : ''}`,
    tabindex: '0',
    dataset: { songId: song.id },
    onContextmenu: withMenu(menu),
    onDblclick: play,
    onPointerup: (event) => {
      if (event.pointerType === 'touch' && !event.target.closest('a, button')) play();
    },
    ...attrs,
  },
  h('div', { class: 'track-index' },
    h('span', null, number),
    h('button', { 'aria-label': `Play ${song.title}`, onClick: play, onDblclick: (e) => e.stopPropagation() }, icon('play'))),
  h('div', { class: 'track-main' },
    h('span', { class: 'track-title truncate', title: song.title }, song.title),
    artistLink(song)),
  showAlbum && h('a', { class: 'track-album truncate', href: `#/album/${encodeURIComponent(song.albumId)}` }, song.album),
  showAlbum && h('span', { class: 'track-year' }, song.year || ''),
  ratingStars(song),
  favouriteButton(song),
  h('span', { class: 'track-time' }, time(song.duration)),
  h('button', {
    class: 'icon-btn row-more',
    'aria-label': `More for ${song.title}`,
    onClick: (event) => {
      event.stopPropagation();
      const box = event.currentTarget.getBoundingClientRect();
      openMenu({ x: box.left, y: box.bottom + 4 }, menu());
    },
    onDblclick: (e) => e.stopPropagation(),
  }, icon('more')));
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target === row) play();
  });
  return row;
}

const COLUMNS = [
  { key: null, label: '#', class: 'col-index' },
  { key: 'title', label: 'Title', class: 'col-title' },
  { key: 'album', label: 'Album', class: 'col-album', albumOnly: true },
  { key: 'year', label: 'Year', class: 'col-year', albumOnly: true },
  { key: 'userRating', label: 'Rating', class: 'col-rating' },
  { key: null, label: '', class: 'col-fav' },
  { key: 'duration', label: 'Time', class: 'col-time' },
  { key: null, label: '', class: 'col-more' },
];

export function trackHead({ showAlbum = true, sort, onSort } = {}) {
  return h('div', { class: 'track-row track-head' }, COLUMNS
    .filter((column) => showAlbum || !column.albumOnly)
    .map((column) => h('span', { class: column.class },
      onSort && column.key
        ? h('button', {
          class: sort.key === column.key ? 'is-sorted' : '',
          onClick: () => onSort(column.key),
        }, column.label, sort.key === column.key ? (sort.descending ? ' ↓' : ' ↑') : '')
        : column.label)));
}

/**
 * A virtualised table over `songs()`, which may change (sorting); call
 * refresh() when it does.
 */
export function trackTable(app, { scroller, songs, showAlbum = true, rowOptions }) {
  const list = virtualList({
    scroller,
    count: songs().length,
    rowHeight: rowHeight(),
    render: (index) => trackRow(app, songs()[index], {
      number: index + 1,
      showAlbum,
      play: () => app.player.playSongs(songs(), { start: index }),
      ...rowOptions?.(index),
    }),
  });
  return { ...list, refresh: () => list.refresh(songs().length) };
}
