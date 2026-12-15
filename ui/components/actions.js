// What the right-click menus offer for tracks, albums and artists.

import { library } from '../data/library.js';
import { h } from '../lib/dom.js';
import { ratingStars } from './annotate.js';
import { report, toast } from './toast.js';

const favouriteItem = (item) => ({
  label: item.starred ? 'Remove from favourites' : 'Add to favourites',
  icon: 'heart',
  run: () => report(library.setStarred(item, !item.starred)),
});

const ratingItem = (item) => ({ element: h('div', { class: 'rating-row' }, 'Rating', ratingStars(item)) });

/** Play / play next / add, for anything that can produce a list of songs. */
function queueItems(app, songs) {
  const run = (use) => () => report(songs().then((list) => {
    if (!list.length) return toast('There is nothing to play here.');
    return use(list);
  }));
  return [
    { label: 'Play now', icon: 'play', run: run((list) => app.player.playSongs(list)) },
    { label: 'Play next', icon: 'playNext', run: run((list) => app.player.playNext(list)) },
    { label: 'Add to queue', icon: 'plus', run: run((list) => app.player.addToQueue(list)) },
  ];
}

const goTo = (label, iconName, hash) => ({ label, icon: iconName, run: () => { location.hash = hash; } });

function links(item) {
  return [
    item.albumId && goTo('Go to album', 'albums', `#/album/${encodeURIComponent(item.albumId)}`),
    item.artistId && goTo('Go to artist', 'artists', `#/artist/${encodeURIComponent(item.artistId)}`),
  ].filter(Boolean);
}

export function songMenu(app, song, { play } = {}) {
  const items = queueItems(app, async () => [song]);
  // "Play now" on a row in a list should carry on through that list.
  if (play) items[0].run = play;
  return [...items, 'separator', ...links(song), 'separator', favouriteItem(song), ratingItem(song)];
}

export function albumMenu(app, album) {
  return [
    ...queueItems(app, async () => (await library.album(album.id)).song),
    'separator',
    ...links({ artistId: album.artistId }),
    favouriteItem(album),
    ratingItem(album),
  ];
}

export function artistMenu(app, artist) {
  return [
    ...queueItems(app, () => library.artistSongs(artist.id)),
    'separator',
    favouriteItem(artist),
    ratingItem(artist),
  ];
}
