// What the right-click menus offer for tracks, albums and artists.

import { library } from '../data/library.js';
import { playlists } from '../data/playlists.js';
import { h } from '../lib/dom.js';
import { buildRadio } from '../player/radio.js';
import { ratingStars } from './annotate.js';
import { addToPlaylist, playlistItems } from './playlist-actions.js';
import { downloadItems } from './download-actions.js';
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

/** An instant mix from one song, or from a random song of an album or artist. */
const radioItem = (app, seed) => ({
  label: 'Start radio',
  icon: 'radio',
  run: () => report(seed().then(async (song) => {
    if (!song) return toast('There is nothing to start a radio from.');
    const queue = await buildRadio(library, song);
    app.player.playSongs(queue);
    return toast(`Radio from ${song.title}.`);
  })),
});

const randomOf = (songs) => songs[Math.floor(Math.random() * songs.length)];

const addItem = (songs) => ({ label: 'Add to playlist…', icon: 'playlist', run: () => report(addToPlaylist(songs)) });

const goTo = (label, iconName, hash) => ({ label, icon: iconName, run: () => { location.hash = hash; } });

function links(item) {
  return [
    item.albumId && goTo('Go to album', 'albums', `#/album/${encodeURIComponent(item.albumId)}`),
    item.artistId && goTo('Go to artist', 'artists', `#/artist/${encodeURIComponent(item.artistId)}`),
  ].filter(Boolean);
}

/** `extra` is what the list the song is in can do with it, such as remove it. */
export function songMenu(app, song, { play, extra = [] } = {}) {
  const items = queueItems(app, async () => [song]);
  // "Play now" on a row in a list should carry on through that list.
  if (play) items[0].run = play;
  return [
    ...items, radioItem(app, async () => song), addItem(async () => [song]), ...downloadItems(app, 'song', song),
    ...(extra.length ? ['separator', ...extra] : []),
    'separator', ...links(song), 'separator', favouriteItem(song), ratingItem(song),
  ];
}

export function albumMenu(app, album) {
  const songs = async () => (await library.album(album.id)).song;
  return [
    ...queueItems(app, songs),
    radioItem(app, async () => randomOf(await songs())),
    addItem(songs),
    ...downloadItems(app, 'album', album),
    'separator',
    ...links({ artistId: album.artistId }),
    favouriteItem(album),
    ratingItem(album),
  ];
}

export function artistMenu(app, artist) {
  return [
    ...queueItems(app, () => library.artistSongs(artist.id)),
    radioItem(app, async () => randomOf(await library.artistSongs(artist.id))),
    addItem(() => library.artistSongs(artist.id)),
    ...downloadItems(app, 'artist', artist),
    'separator',
    favouriteItem(artist),
    ratingItem(artist),
  ];
}

export function playlistMenu(app, playlist) {
  return [
    ...queueItems(app, async () => (await playlists.get(playlist.id)).songs),
    ...downloadItems(app, 'playlist', playlist),
    'separator',
    ...playlistItems(playlist),
  ];
}
