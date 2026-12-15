// Hash routing: each screen is built into its own scrolling element, and going
// back returns to where you were in it.

import { h, replace } from './lib/dom.js';
import { album, albums } from './views/albums.js';
import { artist, artists } from './views/artists.js';
import { downloadsView } from './views/downloads.js';
import { favourites } from './views/favourites.js';
import { genre, genres } from './views/genres.js';
import { home } from './views/home.js';
import { party } from './views/party.js';
import { playlistsView, playlistView } from './views/playlists.js';
import { radio } from './views/radio.js';
import { search } from './views/search.js';
import { settingsView } from './views/settings.js';
import { stats } from './views/stats.js';
import { loading, notice } from './views/shared.js';
import { tracks } from './views/tracks.js';

const ROUTES = {
  home: { view: home, nav: 'home' },
  albums: { view: albums, param: 'sort', nav: 'albums' },
  album: { view: album, param: 'id', nav: 'albums' },
  artists: { view: artists, nav: 'artists' },
  artist: { view: artist, param: 'id', nav: 'artists' },
  tracks: { view: tracks, nav: 'tracks' },
  genres: { view: genres, nav: 'genres' },
  genre: { view: genre, param: 'name', nav: 'genres' },
  favourites: { view: favourites, param: 'tab', nav: 'favourites' },
  search: { view: search, param: 'query', nav: 'search' },
  playlists: { view: playlistsView, nav: 'playlists' },
  playlist: { view: playlistView, param: 'id', nav: 'playlists' },
  downloads: { view: downloadsView, nav: 'downloads' },
  radio: { view: radio, nav: 'radio' },
  party: { view: party, nav: 'party' },
  stats: { view: stats, nav: 'stats' },
  settings: { view: settingsView, nav: 'settings' },
};

export function createRouter(app, main, onNavigate) {
  const positions = new Map();
  let current = null;
  let visit = 0;
  let nextEntry = Date.now();

  async function show() {
    const [, name = 'home', value] = location.hash.split('/');
    const route = ROUTES[name] ?? ROUTES.home;
    const turn = ++visit;

    // A history entry we have seen before means Back or Forward.
    const known = history.state?.entry;
    if (!known) history.replaceState({ entry: nextEntry++ }, '');
    const entry = history.state.entry;

    current?.close();
    const el = h('div', { class: 'view', tabindex: '-1' });
    const placeholder = loading();
    replace(main, el);
    onNavigate(route.nav);
    const wait = setTimeout(() => turn === visit && main.append(placeholder), 150);

    let cleanup;
    current = {
      close() {
        positions.set(entry, el.scrollTop);
        cleanup?.();
        cleanup = null;
      },
    };

    try {
      const result = await route.view(app, el, route.param ? { [route.param]: value && decodeURIComponent(value) } : {});
      if (turn !== visit) return result?.();
      cleanup = result;
      if (known && positions.has(known)) el.scrollTop = positions.get(known);
    } catch (error) {
      if (turn === visit) {
        replace(el, notice('That did not load', error.message, { label: 'Try again', run: show }));
      }
    } finally {
      clearTimeout(wait);
      placeholder.remove();
    }
    return undefined;
  }

  addEventListener('hashchange', show);
  show();

  return {
    /** Rebuilds the current screen, unless it is the one named. */
    refresh({ except } = {}) {
      if (location.hash.split('/')[1] !== except) show();
    },
    destroy() {
      removeEventListener('hashchange', show);
      visit += 1;
      current?.close();
    },
  };
}
