// Answers the library questions the interface asks, from downloaded music only.
// In offline mode the interface works as it always does; it just finds less.
//
// Everything returns what Navidrome would: the same shapes, so no screen needs
// to know the difference.

import { SubsonicError } from '../core/subsonic.js';

const byDiscAndTrack = (a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.track ?? 0) - (b.track ?? 0) || a.title.localeCompare(b.title);
const sum = (items, pick) => items.reduce((total, item) => total + (Number(pick(item)) || 0), 0);
const number = (value, fallback, max = 500) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, max) : fallback;
};
const page = (items, offset, size) => items.slice(offset, offset + size);

function shuffled(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function offlineLibrary({ songs, playlists = [], username = '', random = Math.random }) {
  const sorted = [...songs].sort(byDiscAndTrack);

  // An album is whatever was downloaded of it.
  const groups = new Map();
  for (const song of sorted) {
    const key = song.albumId ?? `${song.album}\n${song.artist}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(song);
  }
  const albums = [...groups.entries()].map(([id, list]) => {
    const [first] = list;
    return {
      id: first.albumId ?? id,
      name: first.album ?? 'Unknown album',
      artist: first.artist,
      artistId: first.artistId,
      coverArt: first.coverArt,
      songCount: list.length,
      duration: sum(list, (s) => s.duration),
      year: first.year,
      genre: first.genre,
      created: list.map((s) => s.created).sort().at(-1),
      playCount: 0,
    };
  });
  const songsOf = (albumId) => groups.get(albumId) ?? [...groups.values()].find((list) => list[0].albumId === albumId) ?? [];

  const artistGroups = new Map();
  for (const album of albums) {
    if (!album.artistId) continue;
    if (!artistGroups.has(album.artistId)) artistGroups.set(album.artistId, []);
    artistGroups.get(album.artistId).push(album);
  }
  const artists = [...artistGroups.entries()].map(([id, list]) => ({
    id, name: list[0].artist, albumCount: list.length, coverArt: list[0].coverArt,
  })).sort((a, b) => a.name.localeCompare(b.name));

  const playlistObject = (playlist) => {
    const entries = playlist.songIds.map((id) => songs.find((song) => song.id === id)).filter(Boolean);
    return {
      id: playlist.id,
      name: playlist.name,
      owner: username,
      songCount: entries.length,
      duration: sum(entries, (s) => s.duration),
      public: false,
      // Downloaded copies are only for listening; changes belong on the server.
      readonly: true,
      coverArt: playlist.cover,
      created: new Date(playlist.changed).toISOString(),
      changed: new Date(playlist.changed).toISOString(),
      entries,
    };
  };
  const strip = ({ entries, ...rest }) => rest;

  const matches = (text, query) => String(text ?? '').toLowerCase().includes(query);

  const handlers = {
    getAlbumList2(params) {
      const size = number(params.size, 10);
      const offset = number(params.offset, 0, 1e6);
      let list = [...albums];
      const newest = () => list.sort((a, b) => String(b.created).localeCompare(String(a.created)));
      switch (params.type) {
        case 'random': list = shuffled(list, random); break;
        case 'alphabeticalByName': list.sort((a, b) => a.name.localeCompare(b.name)); break;
        case 'alphabeticalByArtist': list.sort((a, b) => String(a.artist).localeCompare(String(b.artist)) || a.name.localeCompare(b.name)); break;
        case 'byYear': list = list.filter((a) => a.year >= number(params.fromYear, 0, 9999) && a.year <= number(params.toYear, 9999, 9999)); break;
        case 'byGenre': list = list.filter((a) => a.genre === params.genre); break;
        case 'starred': case 'highest': list = []; break;
        default: newest();
      }
      return { body: { albumList2: { album: page(list, offset, size) } }, total: list.length };
    },

    getAlbum({ id }) {
      const list = songsOf(id);
      if (!list.length) throw new SubsonicError(70, 'data not found');
      const album = albums.find((a) => a.id === list[0].albumId || a.id === id);
      return { body: { album: { ...album, song: list } } };
    },

    getArtists() {
      const index = new Map();
      for (const artist of artists) {
        const letter = /[a-z]/i.test(artist.name[0]) ? artist.name[0].toUpperCase() : '#';
        if (!index.has(letter)) index.set(letter, []);
        index.get(letter).push(artist);
      }
      return { body: { artists: { ignoredArticles: '', index: [...index].map(([name, artist]) => ({ name, artist })) } } };
    },

    getArtist({ id }) {
      const artist = artists.find((a) => a.id === id);
      if (!artist) throw new SubsonicError(70, 'data not found');
      return { body: { artist: { ...artist, album: artistGroups.get(id) } } };
    },

    getGenres() {
      const counts = new Map();
      for (const song of songs) {
        if (!song.genre) continue;
        const entry = counts.get(song.genre) ?? { value: song.genre, songCount: 0, albums: new Set() };
        entry.songCount += 1;
        entry.albums.add(song.albumId);
        counts.set(song.genre, entry);
      }
      return { body: { genres: { genre: [...counts.values()].map(({ albums: set, ...rest }) => ({ ...rest, albumCount: set.size })) } } };
    },

    getSongsByGenre(params) {
      const list = sorted.filter((song) => song.genre === params.genre);
      return { body: { songsByGenre: { song: page(list, number(params.offset, 0, 1e6), number(params.count, 10)) } } };
    },

    getRandomSongs(params) {
      const pool = params.genre ? songs.filter((song) => song.genre === params.genre) : songs;
      return { body: { randomSongs: { song: shuffled(pool, random).slice(0, number(params.size, 10)) } } };
    },

    getSong({ id }) {
      const song = songs.find((s) => s.id === id);
      if (!song) throw new SubsonicError(70, 'data not found');
      return { body: { song } };
    },

    // Not "similar", but enough to keep the radio going with what is here.
    getSimilarSongs(params) {
      const pool = songs.filter((song) => song.id !== params.id);
      return { body: { similarSongs: { song: shuffled(pool, random).slice(0, number(params.count, 20)) } } };
    },

    search3(params) {
      const query = String(params.query ?? '').toLowerCase().replace(/^"|"$/g, '');
      const find = (list, fields) => (query ? list.filter((item) => fields.some((field) => matches(item[field], query))) : list);
      return {
        body: {
          searchResult3: {
            artist: page(find(artists, ['name']), number(params.artistOffset, 0, 1e6), number(params.artistCount, 20, 5000)),
            album: page(find(albums, ['name', 'artist']), number(params.albumOffset, 0, 1e6), number(params.albumCount, 20, 5000)),
            song: page(find(sorted, ['title', 'artist', 'album']), number(params.songOffset, 0, 1e6), number(params.songCount, 20, 5000)),
          },
        },
      };
    },

    getStarred2: () => ({ body: { starred2: {} } }),
    getScanStatus: () => ({ body: { scanStatus: { scanning: false, count: songs.length } } }),

    getPlaylists: () => ({ body: { playlists: { playlist: playlists.map((p) => strip(playlistObject(p))) } } }),

    getPlaylist({ id }) {
      const playlist = playlists.find((p) => p.id === id);
      if (!playlist) throw new SubsonicError(70, 'data not found');
      const { entries, ...rest } = playlistObject(playlist);
      return { body: { playlist: { ...rest, entry: entries } } };
    },
  };

  return {
    knows: (endpoint) => Object.hasOwn(handlers, endpoint),
    handle: (endpoint, params = {}) => handlers[endpoint](params),
  };
}
