import { library } from '../data/library.js';
import { favouriteButton, ratingStars } from '../components/annotate.js';
import { albumMenu } from '../components/actions.js';
import { albumCard, albumRow } from '../components/cards.js';
import { cover } from '../components/cover.js';
import { downloadButton } from '../components/download-actions.js';
import { icon } from '../components/icons.js';
import { openMenu, withMenu } from '../components/menu.js';
import { report } from '../components/toast.js';
import { trackHead, trackRow } from '../components/tracks.js';
import { collection } from '../components/virtual.js';
import { tintFromArt } from '../lib/colour.js';
import { h } from '../lib/dom.js';
import { count, duration } from '../lib/format.js';
import { settings } from '../settings/settings.js';
import { notice, playButtons, viewHead } from './shared.js';

const SORTS = {
  alphabeticalByName: 'Name',
  alphabeticalByArtist: 'Artist',
  newest: 'Recently added',
  recent: 'Recently played',
  frequent: 'Most played',
  highest: 'Top rated',
  byYear: 'Year, newest first',
  random: 'Random',
};
const PAGE = 100;

/**
 * A grid over a paged album list. Pages are fetched as they scroll into view,
 * and placeholders hold their place until then.
 */
export async function albumGrid(app, el, params, { onTotal } = {}) {
  const pages = new Map();
  let total = 0;
  let grid = null;
  let gone = false;

  const fetchPage = (page) => {
    if (!pages.has(page)) {
      const entry = { albums: null };
      pages.set(page, entry);
      entry.ready = library.albums({ ...params, size: PAGE, offset: page * PAGE }).then((result) => {
        entry.albums = result.albums;
        if (!gone) grid?.refresh();
        return result;
      }, (error) => {
        pages.delete(page);
        throw error;
      });
    }
    return pages.get(page);
  };

  const first = await fetchPage(0).ready;
  // Some list types do not report a total; then what arrived is all there is.
  total = first.total ?? first.albums.length;
  onTotal?.(total);
  if (!first.albums.length) return null;

  const list = settings.values.layout === 'list';
  grid = collection({
    scroller: el,
    count: total,
    render(i) {
      const entry = fetchPage(Math.floor(i / PAGE));
      entry.ready.catch(() => {});
      const album = entry.albums?.[i % PAGE];
      if (!album) return h('div', { class: list ? 'media-row' : 'card' }, cover(null));
      return list ? albumRow(app, album) : albumCard(app, album);
    },
  });
  el.append(grid.element);
  grid.draw();

  return () => {
    gone = true;
    grid.destroy();
  };
}

export async function albums(app, el, { sort }) {
  const type = Object.hasOwn(SORTS, sort ?? '') ? sort : 'alphabeticalByName';
  const tally = h('span', { class: 'count' });
  const select = h('select', {
    'aria-label': 'Sort albums',
    onChange: () => { location.hash = `#/albums/${select.value}`; },
  }, Object.entries(SORTS).map(([value, label]) => h('option', { value, selected: value === type }, label)));
  el.append(viewHead('Albums', tally, select));

  const params = type === 'byYear' ? { type, fromYear: 3000, toYear: 0 } : { type };
  const cleanup = await albumGrid(app, el, params, { onTotal: (n) => { tally.textContent = count(n, 'album'); } });
  if (!cleanup) {
    el.append(notice('Nothing here yet', type === 'highest'
      ? 'Rate some albums and they will be listed here.'
      : 'No albums match this view.'));
  }
  return cleanup;
}

export async function album(app, el, { id }) {
  const data = await library.album(id);
  const songs = async () => data.song;
  const discTitles = new Map((data.discTitles ?? []).map((d) => [d.disc, d.title]));
  const multiDisc = new Set(data.song.map((song) => song.discNumber ?? 1)).size > 1;

  const more = h('button', {
    class: 'icon-btn',
    'aria-label': 'More',
    onClick: () => {
      const box = more.getBoundingClientRect();
      openMenu({ x: box.left, y: box.bottom + 4 }, albumMenu(app, data));
    },
  }, icon('more'));

  const hero = h('header', { class: 'hero', onContextmenu: withMenu(() => albumMenu(app, data)) },
    cover(data.coverArt, 600),
    h('div', { class: 'hero-text' },
      h('div', { class: 'hero-kind' }, 'Album'),
      h('h1', null, data.name),
      h('div', { class: 'hero-meta' },
        h('a', { href: `#/artist/${encodeURIComponent(data.artistId)}` }, data.artist),
        [
          data.year,
          data.genre && ['', h('a', { href: `#/genre/${encodeURIComponent(data.genre)}` }, data.genre)],
          count(data.song.length, 'track'),
          duration(data.duration),
        ].filter(Boolean).map((part) => [' · ', Array.isArray(part) ? part[1] : part])),
      h('div', { class: 'hero-actions' }, playButtons(app, songs), downloadButton(app, 'album', data), favouriteButton(data), ratingStars(data), more)));

  const rows = [];
  let disc = null;
  data.song.forEach((song, index) => {
    const number = song.discNumber ?? 1;
    if (multiDisc && number !== disc) {
      disc = number;
      rows.push(h('div', { class: 'disc-row' }, [`DISC ${disc}`, discTitles.get(disc)].filter(Boolean).join(' — ')));
    }
    rows.push(trackRow(app, song, {
      number: song.track || index + 1,
      showAlbum: false,
      play: () => app.player.playSongs(data.song, { start: index }),
    }));
  });

  tintFromArt(hero, hero.querySelector('.cover'));
  el.append(hero, h('div', { class: 'tracks no-album', style: { paddingBottom: '28px' } },
    trackHead({ showAlbum: false }), rows));
}
