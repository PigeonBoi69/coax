import { library } from '../data/library.js';
import { trackHead, trackTable } from '../components/tracks.js';
import { h, replace } from '../lib/dom.js';
import { count, number } from '../lib/format.js';
import { notice, playButtons, viewHead } from './shared.js';

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const album = (a, b) => collator.compare(a.album ?? '', b.album ?? '')
  || (a.discNumber ?? 1) - (b.discNumber ?? 1)
  || (a.track ?? 0) - (b.track ?? 0);

const COMPARE = {
  artist: (a, b) => collator.compare(a.artist ?? '', b.artist ?? '') || album(a, b),
  title: (a, b) => collator.compare(a.title, b.title),
  album,
  year: (a, b) => (a.year ?? 0) - (b.year ?? 0) || album(a, b),
  userRating: (a, b) => (a.userRating ?? 0) - (b.userRating ?? 0) || collator.compare(a.title, b.title),
  duration: (a, b) => (a.duration ?? 0) - (b.duration ?? 0),
};

// Kept for the session, so coming back shows the list as you left it.
let sort = { key: 'artist', descending: false };

export async function tracks(app, el) {
  const tally = h('span', { class: 'count' });
  const tools = h('span', { class: 'hero-actions' });
  const status = h('div', { class: 'notice', role: 'status' }, 'Reading your library…');
  el.append(viewHead('Tracks', tally, tools), status);

  const all = await library.allTracks((loaded, expected) => {
    status.textContent = expected > loaded
      ? `Reading your library… ${number(loaded)} of ${number(expected)}`
      : 'Sorting…';
  });
  if (!el.isConnected) return null;
  if (!all.length) {
    replace(status, notice('No tracks', 'Navidrome has not found any music yet.'));
    return null;
  }

  let songs = [];
  const arrange = () => {
    const compare = COMPARE[sort.key];
    songs = [...all].sort(sort.descending ? (a, b) => compare(b, a) : compare);
  };
  arrange();
  tally.textContent = count(all.length, 'track');
  replace(tools, playButtons(app, async () => songs));

  const head = h('div');
  const table = trackTable(app, { scroller: el, songs: () => songs });
  const drawHead = () => replace(head, trackHead({
    sort,
    onSort(key) {
      sort = { key, descending: sort.key === key && !sort.descending };
      arrange();
      drawHead();
      table.refresh();
    },
  }));
  drawHead();
  status.remove();
  el.append(h('div', { class: 'tracks' }, head, table.element));
  table.draw();
  return table.destroy;
}
