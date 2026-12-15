import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { safeName } from '../server/downloads.js';
import { AUDIO, startFakeNavidrome } from './fake-navidrome.js';
import { browser, startCoax } from './helpers.js';

const alice = { username: 'alice', password: 'wonderland' };
const bob = { username: 'bob', password: 'builder' };
const OFFLINE = { 'x-coax-offline': '1' };

let fake;
let coax;
let music;

async function start({ evil = false, extra = {} } = {}) {
  fake = await startFakeNavidrome({ evil });
  music = mkdtempSync(join(tmpdir(), 'coax-music-'));
  coax = await startCoax({ NAVIDROME_URL: fake.url }, undefined, {
    downloads: { directory: music, background: false, retryScale: 0.001, ...extra },
  });
}

async function signIn(credentials = alice) {
  const person = browser(coax.port);
  const response = await person.login(credentials);
  assert.equal(response.status, 200, response.buffer.toString());
  return { ...person, accountId: response.json.accountId };
}

const until = async (check, what = 'it to happen') => {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Gave up waiting for ${what}`);
};

const list = async (person) => (await person.request('/api/downloads')).json;
const settled = (person) => until(async () => {
  const { queue } = await list(person);
  return queue.every((track) => track.state === 'done' || track.state === 'failed') && queue;
}, 'the queue to finish');
const filesUnder = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)));
const add = (person, kind, id) => person.post('/api/downloads', { kind, id });

beforeEach(() => start());
afterEach(async () => {
  await coax.stop();
  await fake.close();
  rmSync(music, { recursive: true, force: true });
});

describe('downloading', () => {
  test('saves an album as named files in the chosen folder', async () => {
    const me = await signIn();
    const response = await add(me, 'album', 'album-1');
    assert.equal(response.status, 202);
    assert.equal(response.json.songs, 3);
    await until(async () => (await list(me)).collections[0]?.done === 3, 'all three tracks');

    const files = filesUnder(music).filter((name) => !name.includes('.art'));
    assert.deepEqual(files.map((name) => name.split(sep).slice(1).join('/')).sort(), [
      'Fixture/Fixtures/01 Song 1.flac', 'Fixture/Fixtures/02 Song 2.flac', 'Fixture/Fixtures/03 Song 3.flac',
    ]);
    assert.ok(files[0].startsWith('alice @ 127.0.0.1'));
    assert.deepEqual(readFileSync(join(music, files[0])), AUDIO);
    assert.equal((await list(me)).queue.length, 0);
    assert.ok(filesUnder(music).some((name) => name.includes('.art')), 'the cover is kept for offline use');
  });

  test('asks for the original file, or a converted one when settings say so', async () => {
    const me = await signIn();
    await add(me, 'song', 'song-1');
    await settled(me);
    assert.equal(fake.state.requests.filter((r) => r.endpoint === 'download').length, 1);

    await me.request('/api/settings', { method: 'PUT', body: { settings: { downloads: { mode: 'mp3', bitRate: 128 } } } });
    await add(me, 'song', 'song-2');
    await settled(me);
    const converted = fake.state.requests.find((r) => r.endpoint === 'stream' && r.params.get('format') === 'mp3');
    assert.equal(converted.params.get('maxBitRate'), '128');
    assert.ok(filesUnder(music).some((name) => name.endsWith('02 Song 2.mp3')));
  });

  test('pausing keeps what has arrived, and resuming asks only for the rest', async () => {
    let release;
    fake.state.gate = new Promise((resolve) => { release = resolve; });
    const me = await signIn();
    await add(me, 'song', 'song-1');
    await until(async () => (await list(me)).queue[0]?.bytes >= 1000, 'the first bytes');

    await me.post('/api/downloads/pause', { paused: true });
    const paused = await until(async () => {
      const { queue, paused: flag } = await list(me);
      return flag && queue[0]?.state === 'queued' && queue;
    }, 'the pause to take hold');
    assert.ok(paused[0].bytes >= 1000);
    assert.ok(filesUnder(music).some((name) => name.endsWith('.part')));

    fake.state.gate = null;
    release();
    await me.post('/api/downloads/pause', { paused: false });
    await settled(me);
    const requests = fake.state.requests.filter((r) => r.endpoint === 'download');
    assert.equal(requests.length, 2);
    assert.match(requests[1].headers.range, /^bytes=\d+-$/);
    assert.deepEqual(readFileSync(join(music, filesUnder(music).find((name) => name.endsWith('.flac')))), AUDIO);
  });

  test('tries again by itself after a dropped connection', async () => {
    fake.state.cutAfter = 500;
    const me = await signIn();
    await add(me, 'song', 'song-1');
    await until(() => fake.state.requests.some((r) => r.endpoint === 'download'), 'the first attempt');
    fake.state.cutAfter = 0;
    await settled(me);
    assert.deepEqual(readFileSync(join(music, filesUnder(music).find((name) => name.endsWith('.flac')))), AUDIO);
  });

  test('a failed download can be retried by hand', async () => {
    fake.state.cutAfter = 500; // every attempt is cut
    const me = await signIn();
    await add(me, 'song', 'song-1');
    const failed = await until(async () => (await list(me)).queue.find((track) => track.state === 'failed'), 'it to give up');
    assert.ok(failed.error);
    fake.state.cutAfter = 0;
    await me.post('/api/downloads/retry', {});
    await until(async () => (await list(me)).collections[0].done === 1, 'the retry');
  });

  test('says plainly when the server has downloads turned off', async () => {
    fake.state.downloadRole = false;
    const me = await signIn();
    const refused = await add(me, 'album', 'album-1');
    assert.equal(refused.status, 403);
    assert.equal(refused.json.error.code, 'downloads-disabled');
    assert.match(refused.json.error.message, /downloads turned off/);
    assert.equal(filesUnder(music).length, 0);
  });

  test('copes with a server that turns them off after login', async () => {
    const me = await signIn();
    fake.state.downloadRole = false;
    await add(me, 'album', 'album-1');
    const queue = await settled(me);
    assert.ok(queue.every((track) => track.code === 'downloads-disabled'));
    assert.equal(queue.length, 3, 'nothing is left waiting for a server that will not send it');
  });

  test('stops at the storage limit', async () => {
    await coax.stop();
    await fake.close();
    await start({ extra: { limitScale: 1e-6 } });
    const me = await signIn();
    await me.request('/api/settings', { method: 'PUT', body: { settings: { downloads: { limitGb: 10 } } } });
    await add(me, 'album', 'album-1');
    const queue = await settled(me);
    const state = await list(me);
    assert.equal(state.collections[0].done, 2, 'two tracks of 4 KB fit in 10 KB');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].code, 'limit');
    assert.ok(state.usedBytes <= state.limitBytes);
  });
});

describe('keeping files tidy', () => {
  test('a song is only deleted when nothing wants it any more', async () => {
    const me = await signIn();
    await add(me, 'album', 'album-1');
    await add(me, 'playlist', 'pl-1');
    await until(async () => (await list(me)).collections.every((c) => c.done === c.songs), 'both');
    const count = () => filesUnder(music).filter((name) => name.endsWith('.flac')).length;
    assert.equal(count(), 3);

    await me.request('/api/downloads/album/album-1', { method: 'DELETE' });
    assert.equal(count(), 2, 'the two songs in the playlist stay');
    await me.request('/api/downloads/playlist/pl-1', { method: 'DELETE' });
    assert.equal(count(), 0);
    assert.deepEqual(filesUnder(music), [], 'no empty folders or artwork are left behind');
  });

  test('names that try to leave the folder stay inside it', async () => {
    await coax.stop();
    await fake.close();
    await start({ evil: true });
    const me = await signIn();
    await add(me, 'song', 'song-evil');
    await until(async () => (await list(me)).collections[0]?.done === 1, 'the download');
    const [name] = filesUnder(music).filter((file) => file.endsWith('.flac'));
    assert.ok(!name.split(sep).includes('..'));
    assert.ok(existsSync(join(music, name)));
    assert.ok(!existsSync(join(music, '..', 'escape')));
  });

  test('file names are safe on Windows and macOS', () => {
    assert.equal(safeName('AC/DC: Back in Black?'), 'AC_DC_ Back in Black_');
    assert.equal(safeName('..'), 'Unknown');
    assert.equal(safeName('CON'), '_CON');
    assert.equal(safeName('  trailing dots... '), 'trailing dots');
    assert.equal(safeName('x'.repeat(300)).length, 100);
    assert.equal(safeName(undefined, 'Nothing'), 'Nothing');
  });

  test('pinned playlists are kept, and dropped again when unpinned', async () => {
    const me = await signIn();
    await me.request('/api/settings', { method: 'PUT', body: { settings: { downloads: { keepPinned: true } } } });
    const account = coax.store.account(me.accountId);
    await coax.downloads.syncPinned(account, ['pl-1']);
    await until(async () => (await list(me)).collections[0]?.done === 2, 'the playlist');
    assert.equal((await list(me)).collections[0].auto, true);

    await coax.downloads.syncPinned(account, []);
    assert.equal((await list(me)).collections.length, 0);
    assert.equal(filesUnder(music).length, 0);
  });

  test('a playlist someone chose to download is not dropped by unpinning', async () => {
    const me = await signIn();
    await me.request('/api/settings', { method: 'PUT', body: { settings: { downloads: { keepPinned: true } } } });
    await add(me, 'playlist', 'pl-1');
    await coax.downloads.syncPinned(coax.store.account(me.accountId), []);
    assert.equal((await list(me)).collections.length, 1);
  });
});

describe('whose downloads are whose', () => {
  test('another account cannot see, play or remove them', async () => {
    const me = await signIn();
    await add(me, 'song', 'song-1');
    await settled(me);
    const other = await signIn(bob);

    assert.deepEqual((await list(other)).collections, []);
    assert.equal((await other.request('/api/offline/stream/song-1')).status, 404);
    assert.equal((await other.request('/api/offline/art/album-1')).status, 404);
    await other.request('/api/downloads/song/song-1', { method: 'DELETE' });
    assert.equal((await me.request('/api/offline/stream/song-1')).status, 200);
    assert.equal((await browser(coax.port).request('/api/downloads')).status, 401);
  });

  test('each account has its own folder', async () => {
    const me = await signIn();
    const other = await signIn(bob);
    await add(me, 'song', 'song-1');
    await add(other, 'song', 'song-1');
    await settled(me);
    await settled(other);
    const folders = new Set(filesUnder(music).filter((n) => n.endsWith('.flac')).map((n) => n.split(sep)[0]));
    assert.equal(folders.size, 2);
  });

  test('the web app has no download manager', async () => {
    await coax.stop();
    await fake.close();
    fake = await startFakeNavidrome();
    coax = await startCoax({ NAVIDROME_URL: fake.url });
    const me = await signIn();
    assert.equal((await me.request('/api/downloads')).status, 404);
    assert.equal((await me.request('/api/offline/stream/song-1')).status, 404);
    assert.equal((await browser(coax.port).request('/api/config')).json.offline, false);
  });
});

describe('listening offline', () => {
  const ready = async () => {
    const me = await signIn();
    await add(me, 'album', 'album-1');
    await add(me, 'playlist', 'pl-1');
    await until(async () => (await list(me)).collections.every((c) => c.done === c.songs), 'the downloads');
    return me;
  };

  test('plays downloaded files, including from the middle', async () => {
    const me = await ready();
    const whole = await me.request('/api/offline/stream/song-2');
    assert.equal(whole.status, 200);
    assert.deepEqual(whole.buffer, AUDIO);
    const part = await me.request('/api/offline/stream/song-2', { headers: { range: 'bytes=100-199' } });
    assert.equal(part.status, 206);
    assert.deepEqual(part.buffer, AUDIO.subarray(100, 200));
    assert.equal((await me.request('/api/offline/stream/nope')).status, 404);
  });

  test('answers library questions from what is downloaded, without the server', async () => {
    const me = await ready();
    fake.state.unreachable = true;
    const before = fake.state.requests.length;
    const ask = (path) => me.request(`/api/rest/${path}`, { headers: OFFLINE });

    const albums = await ask('getAlbumList2?type=newest&size=10');
    assert.equal(albums.json.albumList2.album[0].name, 'Fixtures');
    assert.equal(albums.json.albumList2.album[0].songCount, 3);
    assert.equal(albums.headers['x-total-count'], '1');
    assert.equal((await ask('getAlbum?id=album-1')).json.album.song.length, 3);
    assert.equal((await ask('getArtists')).json.artists.index[0].artist[0].name, 'Fixture');
    assert.equal((await ask('search3?query=song%202')).json.searchResult3.song[0].id, 'song-2');
    const playlists = (await ask('getPlaylists')).json.playlists.playlist;
    assert.deepEqual([playlists[0].name, playlists[0].readonly, playlists[0].songCount], ['Mix', true, 2]);
    assert.equal((await ask('getPlaylist?id=pl-1')).json.playlist.entry.length, 2);
    assert.equal((await ask('getAlbum?id=elsewhere')).status, 404);
    assert.equal(fake.state.requests.length, before, 'nothing was asked of the server');
  });

  test('refuses changes that need the server, and keeps the finished plays', async () => {
    const me = await ready();
    const refused = await me.request('/api/rest/star', { method: 'POST', body: { id: 'song-1' }, headers: OFFLINE });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.error.code, 'offline');
    assert.equal((await me.request('/api/rest/createPlaylist', { method: 'POST', body: { name: 'x' }, headers: OFFLINE })).status, 409);

    const play = { id: 'song-1', submission: true, time: 1_700_000_000_000 };
    assert.equal((await me.request('/api/rest/scrobble', { method: 'POST', body: play, headers: OFFLINE })).status, 202);
    // "Now playing" and progress reports have no use later.
    await me.request('/api/rest/scrobble', { method: 'POST', body: { id: 'song-1', submission: false }, headers: OFFLINE });
    await me.request('/api/rest/reportPlayback', { method: 'POST', body: { mediaId: 'song-1' }, headers: OFFLINE });
    assert.equal((await list(me)).pending, 1);
  });

  test('sends plays made offline, with the time they happened, once the server is back', async () => {
    const me = await ready();
    const plays = [1_700_000_000_000, 1_700_000_300_000];
    for (const time of plays) {
      await me.request('/api/rest/scrobble', { method: 'POST', body: { id: 'song-1', submission: true, time }, headers: OFFLINE });
    }
    const sent = () => fake.state.requests.filter((r) => r.endpoint === 'scrobble');

    fake.state.unreachable = true;
    assert.equal((await me.request('/api/offline/status')).json.reachable, false);
    const stuck = await me.post('/api/offline/flush');
    assert.deepEqual(stuck.json, { sent: 0, remaining: 2 });

    fake.state.unreachable = false;
    fake.state.requests.length = 0;
    assert.equal((await me.request('/api/offline/status')).json.reachable, true);
    const done = await me.post('/api/offline/flush');
    assert.deepEqual(done.json, { sent: 2, remaining: 0 });
    assert.deepEqual(sent().map((r) => r.params.get('time')), plays.map(String));
    assert.ok(sent().every((r) => r.params.get('submission') === 'true' && r.params.get('id') === 'song-1'));
  });

  test('the offline header does nothing for a browser with no download manager', async () => {
    await coax.stop();
    await fake.close();
    fake = await startFakeNavidrome();
    coax = await startCoax({ NAVIDROME_URL: fake.url });
    const me = await signIn();
    const response = await me.request('/api/rest/getAlbumList2?type=newest', { headers: OFFLINE });
    assert.equal(response.headers['x-total-count'], '42', 'it still asked the real server');
  });
});

describe('saving in the browser', () => {
  test('a song comes as an attachment, an album as a zip', async () => {
    await coax.stop();
    await fake.close();
    fake = await startFakeNavidrome();
    coax = await startCoax({ NAVIDROME_URL: fake.url });
    const me = await signIn();
    const song = await me.request('/api/download/song-1');
    assert.equal(song.status, 200);
    assert.match(song.headers['content-disposition'], /^attachment/);
    assert.deepEqual(song.buffer, AUDIO);
    const album = await me.request('/api/download/album-1');
    assert.equal(album.headers['content-type'], 'application/zip');
    assert.match(album.headers['content-disposition'], /Fixtures\.zip/);
    assert.equal((await browser(coax.port).request('/api/download/song-1')).status, 401);
  });

  test('explains when downloads are off', async () => {
    await coax.stop();
    await fake.close();
    fake = await startFakeNavidrome();
    fake.state.downloadRole = false;
    coax = await startCoax({ NAVIDROME_URL: fake.url });
    const me = await signIn();
    const response = await me.request('/api/download/song-1');
    assert.equal(response.status, 403);
    assert.equal(response.json.error.code, 'downloads-disabled');
  });
});
