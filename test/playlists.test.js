import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { buildM3u, matchEntries, parseM3u } from '../ui/lib/m3u.js';
import {
  addFolder, isPinned, movePin, pin, removeFolder, sanitizePins, stepPin, unpin,
} from '../ui/playlists/pins.js';
import { startFakeNavidrome } from './fake-navidrome.js';
import { browser, startCoax } from './helpers.js';

const ids = (pins) => pins.map((entry) => (entry.type === 'folder' ? [entry.id, ...entry.items] : entry.id));

describe('pins', () => {
  const start = ['a', 'b', 'c'].reduce(pin, []);

  test('pin once, unpin from anywhere', () => {
    assert.deepEqual(ids(pin(start, 'a')), ['a', 'b', 'c']);
    const filed = movePin(addFolder(start, 'f', 'Mornings'), { type: 'playlist', id: 'b' }, { folder: 'f' });
    assert.ok(isPinned(filed, 'b'));
    assert.deepEqual(ids(unpin(filed, 'b')), ['a', 'c', ['f']]);
  });

  test('move among themselves and into folders', () => {
    assert.deepEqual(ids(movePin(start, { type: 'playlist', id: 'c' }, { before: 'a' })), ['c', 'a', 'b']);
    let pins = addFolder(start, 'f', 'Mornings');
    pins = movePin(pins, { type: 'playlist', id: 'a' }, { folder: 'f' });
    pins = movePin(pins, { type: 'playlist', id: 'c' }, { folder: 'f', before: 'a' });
    assert.deepEqual(ids(pins), ['b', ['f', 'c', 'a']]);
    assert.deepEqual(ids(stepPin(pins, { type: 'playlist', id: 'c' }, 1)), ['b', ['f', 'a', 'c']]);
    assert.deepEqual(ids(stepPin(pins, { type: 'folder', id: 'f' }, -1)), [['f', 'c', 'a'], 'b']);
    assert.deepEqual(ids(removeFolder(pins, 'f')), ['b', 'c', 'a']);
  });

  test('folders do not go inside folders', () => {
    const pins = addFolder(addFolder([], 'f', 'One'), 'g', 'Two');
    assert.equal(movePin(pins, { type: 'folder', id: 'g' }, { folder: 'f' }), pins);
  });

  test('are cleaned before they are stored', () => {
    const cleaned = sanitizePins([
      { type: 'playlist', id: 'a', extra: true },
      { type: 'playlist', id: 'a' },
      { type: 'folder', id: 'f', name: '   ', items: ['a', 'b', 'b', 7] },
      { type: 'script', id: 'x' },
      null,
    ]);
    assert.deepEqual(cleaned, [
      { type: 'playlist', id: 'a' },
      { type: 'folder', id: 'f', name: 'Folder', open: true, items: ['b'] },
    ]);
  });
});

const song = (id, artist, title, path, duration = 200) => ({ id, artist, title, path, duration });

describe('M3U', () => {
  const library = [
    song('1', 'Vela Harbour', 'Ebb', 'Vela Harbour/Night Tide/08 - Ebb.flac'),
    song('2', 'Kestrel Array', 'Fix', 'Kestrel Array/Dead Reckoning/05 - Fix.flac', 90),
    song('3', 'Juniper Static', 'Carrier', 'Juniper Static/Longwave/01 - Carrier.m4a'),
    song('4', 'Someone Else', 'Carrier', 'Someone Else/Radio/01 - Carrier.mp3', 100),
  ];
  const found = (text) => matchEntries(parseM3u(text).entries, library);

  test('comes back the same after export and import', () => {
    const parsed = parseM3u(buildM3u('Evening', library.slice(0, 2)));
    assert.equal(parsed.name, 'Evening');
    assert.deepEqual(matchEntries(parsed.entries, library).found.map((s) => s.id), ['1', '2']);
  });

  test('finds tracks under another machine’s folders', () => {
    const { found: songs } = found('D:\\Music\\Vela Harbour\\Night Tide\\08 - Ebb.flac\r\nfile:///Users/x/Music/Kestrel%20Array/Dead%20Reckoning/05%20-%20Fix.flac');
    assert.deepEqual(songs.map((s) => s.id), ['1', '2']);
  });

  test('falls back to artist and title, then to a title that is unambiguous', () => {
    const { found: songs, missing } = found([
      '#EXTM3U',
      '#EXTINF:200,Juniper Static - Carrier',
      'somewhere/else.ogg',
      '#EXTINF:90,Fix',
      'x.mp3',
      '#EXTINF:30,Ebb',
      'wrong-length.mp3',
      'mystery.mp3',
    ].join('\n'));
    assert.deepEqual(songs.map((s) => s.id), ['3', '2']);
    assert.deepEqual(missing, ['Ebb', 'mystery.mp3']);
  });

  test('does not guess between two songs of the same name', () => {
    assert.deepEqual(found('Carrier.wav').found, []);
  });
});

describe('playlists and pins between users', () => {
  let fake;
  let coax;
  let alice;
  let bob;
  before(async () => {
    fake = await startFakeNavidrome();
    coax = await startCoax({ NAVIDROME_URL: fake.url });
    alice = browser(coax.port);
    bob = browser(coax.port);
    await alice.login({ username: 'alice', password: 'wonderland' });
    await bob.login({ username: 'bob', password: 'builder' });
  });
  after(async () => {
    await coax.stop();
    await fake.close();
  });

  const save = (person, pins) => person.request('/api/pins', { method: 'PUT', body: { pins } });
  const load = async (person) => (await person.request('/api/pins')).json.pins;

  test('each person has their own pins', async () => {
    await save(alice, [{ type: 'playlist', id: 'alice-mix' }]);
    assert.deepEqual(await load(bob), []);
    await save(bob, [{ type: 'playlist', id: 'bob-mix' }]);
    assert.deepEqual((await load(alice)).map((p) => p.id), ['alice-mix']);
  });

  test('pins need a session', async () => {
    assert.equal((await browser(coax.port).request('/api/pins')).status, 401);
  });

  test('a playlist request goes to Navidrome as whoever is signed in, whatever it claims', async () => {
    fake.state.requests.length = 0;
    const response = await bob.post('/api/rest/updatePlaylist', {
      playlistId: 'alice-mix', name: 'mine now', u: 'alice', t: 'forged', s: 'forged',
    });
    assert.equal(response.status, 403);
    const [sent] = fake.state.requests;
    assert.deepEqual(sent.params.getAll('u'), ['bob']);
    assert.ok(!sent.params.getAll('t').includes('forged'));
  });

  test('a long track list is sent whole', async () => {
    fake.state.requests.length = 0;
    const songId = Array.from({ length: 5000 }, (_, i) => `song-number-${i}-abcdef`);
    assert.equal((await alice.post('/api/rest/createPlaylist', { name: 'Big', songId })).status, 200);
    assert.equal(fake.state.requests[0].params.getAll('songId').length, 5000);
  });
});
