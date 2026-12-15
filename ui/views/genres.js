import { library } from '../data/library.js';
import { toneFor } from '../lib/colour.js';
import { h } from '../lib/dom.js';
import { count } from '../lib/format.js';
import { albumGrid } from './albums.js';
import { notice, playButtons, viewHead } from './shared.js';

export async function genres(app, el) {
  const list = await library.genres();
  el.append(viewHead('Genres', h('span', { class: 'count' }, count(list.length, 'genre'))));
  if (!list.length) {
    el.append(notice('No genres', 'None of your files have a genre tag.'));
    return;
  }
  const tiles = list.map((genre) => {
    const tile = h('a', { class: 'genre-tile', href: `#/genre/${encodeURIComponent(genre.value)}` },
      h('strong', { class: 'truncate' }, genre.value),
      h('span', null, `${count(genre.albumCount, 'album')} · ${count(genre.songCount, 'track')}`));
    tile.style.setProperty('--tone', toneFor(genre.value));
    return tile;
  });
  el.append(h('div', { class: 'view-pad' }, h('div', { class: 'genre-grid' }, tiles)));
}

export async function genre(app, el, { name }) {
  el.append(viewHead(name, h('span', { class: 'hero-actions' }, playButtons(
    app,
    () => library.genreSongs(name),
    { shuffled: () => library.randomSongs({ genre: name }) },
  ))));
  const cleanup = await albumGrid(app, el, { type: 'byGenre', genre: name });
  if (!cleanup) el.append(notice('No albums', 'Nothing is filed under this genre.'));
  return cleanup;
}
