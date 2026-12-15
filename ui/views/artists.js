import { library } from '../data/library.js';
import { artistMenu } from '../components/actions.js';
import { favouriteButton, ratingStars } from '../components/annotate.js';
import { albumCard, artistCard, artistRow } from '../components/cards.js';
import { cover } from '../components/cover.js';
import { downloadButton } from '../components/download-actions.js';
import { withMenu } from '../components/menu.js';
import { collection } from '../components/virtual.js';
import { tintFromArt } from '../lib/colour.js';
import { h } from '../lib/dom.js';
import { count } from '../lib/format.js';
import { settings } from '../settings/settings.js';
import { notice, playButtons, viewHead } from './shared.js';

export async function artists(app, el) {
  const list = await library.artists();
  el.append(viewHead('Artists', h('span', { class: 'count' }, count(list.length, 'artist'))));
  if (!list.length) {
    el.append(notice('No artists', 'Navidrome has not found any music yet.'));
    return null;
  }
  const item = settings.values.layout === 'list' ? artistRow : artistCard;
  const grid = collection({ scroller: el, count: list.length, render: (i) => item(app, list[i]) });
  el.append(grid.element);
  grid.draw();
  return grid.destroy;
}

export async function artist(app, el, { id }) {
  const data = await library.artist(id);
  const songs = () => library.artistSongs(id);

  const picture = cover(data.coverArt, 600, { round: true, initialsOf: data.name });
  const hero =
    h('header', { class: 'hero', onContextmenu: withMenu(() => artistMenu(app, data)) },
      picture,
      h('div', { class: 'hero-text' },
        h('div', { class: 'hero-kind' }, 'Artist'),
        h('h1', null, data.name),
        h('div', { class: 'hero-meta' }, count(data.album.length, 'album')),
        h('div', { class: 'hero-actions' }, playButtons(app, songs), downloadButton(app, 'artist', data), favouriteButton(data), ratingStars(data))));
  tintFromArt(hero, picture);
  el.append(
    hero,
    h('div', { class: 'view-pad' },
      h('div', { class: 'grid' }, data.album.map((album) => albumCard(app, album, { subtitle: 'year' })))));
}
