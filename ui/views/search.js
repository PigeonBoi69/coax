import { albumCard, artistCard } from '../components/cards.js';
import { playlistMenu } from '../components/actions.js';
import { cover } from '../components/cover.js';
import { withMenu } from '../components/menu.js';
import { playlistHref } from '../components/playlist-actions.js';
import { shelf } from '../components/shelf.js';
import { trackHead, trackRow } from '../components/tracks.js';
import { library } from '../data/library.js';
import { playlists } from '../data/playlists.js';
import { h, replace } from '../lib/dom.js';
import { viewHead } from './shared.js';

const SONGS = 50;
const WAIT_MS = 180;

function playlistCard(app, playlist) {
  const href = playlistHref(playlist.id);
  return h('div', { class: 'card', onContextmenu: withMenu(() => playlistMenu(app, playlist)) },
    h('a', { href, class: 'card-art', tabindex: '-1', 'aria-hidden': 'true' }, cover(playlist.coverArt, 300)),
    h('a', { href, class: 'card-title truncate' }, playlist.name),
    h('span', { class: 'card-sub' }, playlists.isMine(playlist) ? 'Playlist' : `By ${playlist.owner}`));
}

export async function search(app, el, { query = '' }) {
  const results = h('div', { class: 'view-pad', 'aria-live': 'polite' });
  let turn = 0;
  let timer = 0;

  const input = h('input', {
    type: 'search',
    class: 'search-input',
    placeholder: 'Artists, albums, tracks and playlists',
    'aria-label': 'Search',
    value: query,
    autocomplete: 'off',
    spellcheck: 'false',
    onInput: () => {
      // Keep the address in step without adding a history entry per letter.
      history.replaceState(history.state, '', input.value ? `#/search/${encodeURIComponent(input.value)}` : '#/search');
      clearTimeout(timer);
      timer = setTimeout(() => run(input.value), WAIT_MS);
    },
  });
  el.append(viewHead('Search', input), results);

  async function run(text) {
    const wanted = text.trim();
    const mine = ++turn;
    if (!wanted) return replace(results);

    let found;
    let lists;
    try {
      [found, lists] = await Promise.all([library.search(wanted, { songs: SONGS }), playlists.list()]);
    } catch (error) {
      if (mine === turn) replace(results, h('p', { class: 'notice' }, error.message));
      return undefined;
    }
    // A slower answer to an earlier query must not replace a newer one.
    if (mine !== turn) return undefined;

    const matching = lists.filter((playlist) => playlist.name.toLowerCase().includes(wanted.toLowerCase()));
    const { artists, albums, songs } = found;
    if (!artists.length && !albums.length && !songs.length && !matching.length) {
      return replace(results, h('p', { class: 'notice' }, `Nothing matches “${wanted}”.`));
    }

    const rows = h('div', { class: 'tracks' });
    const more = h('button', { class: 'btn', onClick: () => loadMore() }, 'Show more tracks');
    const addRows = (batch, from) => batch.forEach((song, i) => rows.append(trackRow(app, song, {
      number: from + i + 1,
      showAlbum: true,
      play: () => app.player.playSongs(songs, { start: from + i }),
    })));
    async function loadMore() {
      more.disabled = true;
      const next = (await library.search(wanted, { songs: SONGS, songOffset: songs.length, only: 'songs' })).songs;
      addRows(next, songs.length);
      songs.push(...next);
      more.disabled = false;
      more.hidden = next.length < SONGS;
    }
    rows.append(trackHead());
    addRows(songs, 0);
    more.hidden = songs.length < SONGS;

    return replace(results,
      shelf({ title: 'Artists', items: artists.map((artist) => artistCard(app, artist)) }),
      shelf({ title: 'Albums', items: albums.map((album) => albumCard(app, album)) }),
      shelf({ title: 'Playlists', items: matching.map((playlist) => playlistCard(app, playlist)) }),
      songs.length > 0 && h('section', { class: 'shelf' },
        h('div', { class: 'shelf-head' }, h('h2', null, 'Tracks')),
        rows, more));
  }

  // After the router has put the view on screen.
  setTimeout(() => el.isConnected && input.focus({ preventScroll: true }));
  await run(query);
  return () => {
    turn += 1;
    clearTimeout(timer);
  };
}
