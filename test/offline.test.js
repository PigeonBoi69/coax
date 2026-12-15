import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SubsonicError } from '../core/subsonic.js';
import { offlineLibrary } from '../server/offline-library.js';
import { DEFAULTS, sanitizeSettings } from '../ui/settings/schema.js';
import { bytes } from '../ui/lib/format.js';

const song = (id, over = {}) => ({
  id, title: `Song ${id}`, artist: 'A', artistId: 'a1', album: 'Alpha', albumId: 'al1', track: Number(id), duration: 100,
  genre: 'Folk', year: 2001, coverArt: 'al1', created: '2026-01-01T00:00:00.000Z', ...over,
});
const songs = [
  song('2'), song('1'),
  song('3', { album: 'Beta', albumId: 'al2', artist: 'B', artistId: 'b1', genre: 'Rock', year: 1999, created: '2026-02-01T00:00:00.000Z' }),
];
const library = offlineLibrary({
  songs,
  playlists: [{ id: 'p1', name: 'Mix', cover: 'al1', songIds: ['3', 'missing', '1'], changed: 1_700_000_000_000 }],
  username: 'me',
  random: () => 0,
});
const ask = (endpoint, params) => library.handle(endpoint, params);

describe('offline library', () => {
  test('lists albums by what was downloaded, newest first', () => {
    const { body, total } = ask('getAlbumList2', { type: 'newest', size: '10' });
    assert.deepEqual(body.albumList2.album.map((album) => album.name), ['Beta', 'Alpha']);
    assert.equal(total, 2);
    assert.equal(body.albumList2.album[1].songCount, 2);
  });

  test('pages, sorts and filters albums', () => {
    const names = (params) => ask('getAlbumList2', params).body.albumList2.album.map((a) => a.name);
    assert.deepEqual(names({ type: 'alphabeticalByName', size: '1', offset: '1' }), ['Beta']);
    assert.deepEqual(names({ type: 'byGenre', genre: 'Rock' }), ['Beta']);
    assert.deepEqual(names({ type: 'byYear', fromYear: '2000', toYear: '2010' }), ['Alpha']);
    assert.deepEqual(names({ type: 'starred' }), []);
  });

  test('an album’s songs come in track order, and missing ones are an error', () => {
    assert.deepEqual(ask('getAlbum', { id: 'al1' }).body.album.song.map((s) => s.id), ['1', '2']);
    assert.throws(() => ask('getAlbum', { id: 'nope' }), (error) => error instanceof SubsonicError && error.code === 70);
  });

  test('artists are grouped by initial', () => {
    const { index } = ask('getArtists').body.artists;
    assert.deepEqual(index.map((group) => group.name), ['A', 'B']);
    assert.equal(ask('getArtist', { id: 'a1' }).body.artist.album.length, 1);
  });

  test('searches titles, artists and albums, and an empty search lists everything', () => {
    const found = ask('search3', { query: 'beta' }).body.searchResult3;
    assert.deepEqual([found.album.length, found.song.map((s) => s.id)], [1, ['3']]);
    assert.equal(ask('search3', { query: '', songCount: '2', songOffset: '1' }).body.searchResult3.song.length, 2);
  });

  test('genres count songs and albums', () => {
    const genres = ask('getGenres').body.genres.genre;
    assert.deepEqual(genres.find((g) => g.value === 'Folk'), { value: 'Folk', songCount: 2, albumCount: 1 });
    assert.deepEqual(ask('getSongsByGenre', { genre: 'Rock', count: '5' }).body.songsByGenre.song.map((s) => s.id), ['3']);
  });

  test('playlists are read only and hold what is downloaded', () => {
    const [mix] = ask('getPlaylists').body.playlists.playlist;
    assert.deepEqual([mix.readonly, mix.songCount, mix.owner, mix.public], [true, 2, 'me', false]);
    assert.deepEqual(ask('getPlaylist', { id: 'p1' }).body.playlist.entry.map((s) => s.id), ['3', '1']);
  });

  test('radio and random fall back to what is here', () => {
    assert.equal(ask('getRandomSongs', { size: '2' }).body.randomSongs.song.length, 2);
    assert.ok(ask('getSimilarSongs', { id: '1' }).body.similarSongs.song.every((s) => s.id !== '1'));
  });

  test('knows only what it can answer', () => {
    assert.ok(library.knows('getAlbum'));
    assert.ok(!library.knows('getLyricsBySongId'));
    assert.ok(!library.knows('constructor'));
  });
});

describe('download settings', () => {
  test('have safe defaults and limits', () => {
    assert.deepEqual(sanitizeSettings({}).downloads, DEFAULTS.downloads);
    const odd = sanitizeSettings({ downloads: { mode: 'wav', bitRate: 1, limitGb: 7, keepPinned: 'yes' } }).downloads;
    assert.deepEqual(odd, DEFAULTS.downloads);
    const set = sanitizeSettings({ downloads: { mode: 'opus', bitRate: 128, limitGb: 50, keepPinned: true } }).downloads;
    assert.deepEqual(set, { mode: 'opus', bitRate: 128, limitGb: 50, keepPinned: true });
  });

  test('sizes are written plainly', () => {
    assert.equal(bytes(0), '0 B');
    assert.equal(bytes(999), '999 B');
    assert.equal(bytes(1500), '1.5 KB');
    assert.equal(bytes(2_900_000), '2.9 MB');
    assert.equal(bytes(250_000_000), '250 MB');
    assert.equal(bytes(12_345_000_000), '12.3 GB');
  });
});
