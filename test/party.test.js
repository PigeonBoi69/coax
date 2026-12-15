import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { PartyHost } from '../ui/player/party-host.js';
import { qrModules, qrSvg } from '../ui/lib/qr.js';
import { lanAddress } from '../server/party.js';
import { startFakeNavidrome } from './fake-navidrome.js';
import { browser, startCoax } from './helpers.js';

const open = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

async function setup(env = {}) {
  const fake = await startFakeNavidrome();
  const coax = await startCoax({ NAVIDROME_URL: fake.url, ...env });
  open.push(async () => { await coax.stop(); await fake.close(); });
  const alice = browser(coax.port);
  await alice.login({ username: 'alice', password: 'wonderland' });
  const guest = browser(coax.port); // never logs in
  return { fake, coax, alice, guest };
}

const start = async (who, body = {}) => (await who.request('/api/party', { method: 'POST', body })).json;
const guestCall = (guest, token, path, options) => guest.request(`/party/${token}/api${path}`, { headers: { 'x-coax': '1' }, ...options });

describe('party mode', () => {
  test('a guest can search, see art and add a song, with no login', async () => {
    const { alice, guest } = await setup();
    const { token, active } = await start(alice, { name: 'Friday' });
    assert.equal(active, true);
    assert.ok(token.length >= 24);

    const page = await guest.request(`/party/${token}`);
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);

    assert.equal((await guestCall(guest, token, '/state')).json.name, 'Friday');
    const found = await guestCall(guest, token, '/search?q=a');
    assert.equal(found.status, 200);
    const query = await guestCall(guest, token, '/search?q=the');
    assert.ok(Array.isArray(query.json.songs));

    const song = (await alice.request('/api/rest/search3?query=the')).json.searchResult3?.song?.[0];
    assert.ok(song, 'the fake library has a song to add');
    const added = await guestCall(guest, token, '/add', { method: 'POST', body: { id: song.id, name: 'Sam' } });
    assert.equal(added.status, 201);
    assert.equal(added.json.added.title, song.title);

    const collected = (await alice.request('/api/party/requests', { method: 'POST' })).json;
    assert.deepEqual(collected.requests.map((r) => [r.id, r.by]), [[song.id, 'Sam']]);
    const again = (await alice.request('/api/party/requests', { method: 'POST' })).json;
    assert.deepEqual(again.requests, [], 'each request is collected once');
  });

  test('the link opens the guest routes and nothing else', async () => {
    const { alice, guest } = await setup();
    const { token } = await start(alice);
    for (const path of ['/api/session', '/api/rest/getPlaylists', '/api/rest/getSong?id=x', '/api/settings', '/api/pins', '/api/stream/x', '/api/party', '/api/radio/x']) {
      assert.equal((await guest.request(path)).status, 401, `${path} needs a login`);
    }
    // The token is not a session cookie, and does not work in the API paths.
    const sneaky = await guest.request('/api/session', { headers: { cookie: `coax_session=${token}`, authorization: `Bearer ${token}` } });
    assert.equal(sneaky.status, 401);
    assert.equal((await guestCall(guest, token, '/rest/getPlaylists')).status, 404);
    assert.equal((await guestCall(guest, token, '/settings')).status, 404);
    assert.equal((await guestCall(guest, token, '/art/..%2F..%2Fsession')).status, 404);
  });

  test('guests must come from the party page, and can only pick real songs', async () => {
    const { alice, guest } = await setup();
    const { token } = await start(alice);
    const noHeader = await guest.request(`/party/${token}/api/add`, { method: 'POST', body: { id: 'x' }, headers: { 'x-coax': '0' } });
    assert.equal(noHeader.status, 403);
    assert.equal((await guestCall(guest, token, '/add', { method: 'POST', body: { id: '../../x' } })).status, 400);
    assert.equal((await guestCall(guest, token, '/add', { method: 'POST', body: { id: 'no-such-song' } })).status, 404);
    assert.equal((await alice.request('/api/party/requests', { method: 'POST' })).json.requests.length, 0);
  });

  test('wrong, ended and other people’s tokens all look the same', async () => {
    const { alice, guest } = await setup();
    const { token } = await start(alice);
    const wrong = await guestCall(guest, 'not-a-real-token', '/state');
    assert.equal(wrong.status, 404);
    await alice.request('/api/party', { method: 'DELETE' });
    const ended = await guestCall(guest, token, '/state');
    assert.equal(ended.status, 404);
    assert.deepEqual(ended.json, wrong.json);
    assert.equal((await guest.request(`/party/${token}`)).status, 404);

  });

  test('requests go only to the account that started the party', async () => {
    const { alice, guest, coax } = await setup();
    const { token } = await start(alice);
    const song = (await alice.request('/api/rest/search3?query=the')).json.searchResult3.song[0];
    await guestCall(guest, token, '/add', { method: 'POST', body: { id: song.id } });

    const bob = browser(coax.port);
    assert.equal((await bob.login({ username: 'bob', password: 'builder' })).status, 200);
    assert.equal((await bob.request('/api/party')).json.active, false, 'they have no party of their own');
    assert.deepEqual((await bob.request('/api/party/requests', { method: 'POST' })).json.requests, []);
    assert.equal((await bob.request('/api/party', { method: 'DELETE' })).json.active, false);
    assert.equal((await guestCall(guest, token, '/state')).status, 200, 'and cannot end hers');
    assert.equal((await alice.request('/api/party/requests', { method: 'POST' })).json.requests.length, 1);
  });

  test('starting again replaces the old link', async () => {
    const { alice, guest } = await setup();
    const first = (await start(alice)).token;
    const second = (await start(alice)).token;
    assert.notEqual(first, second);
    assert.equal((await guestCall(guest, first, '/state')).status, 404);
    assert.equal((await guestCall(guest, second, '/state')).status, 200);
  });

  test('guests are slowed down if they add too fast', async () => {
    const { alice, guest } = await setup();
    const { token } = await start(alice);
    const song = (await alice.request('/api/rest/search3?query=the')).json.searchResult3.song[0];
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await guestCall(guest, token, '/add', { method: 'POST', body: { id: song.id } })).status);
    assert.ok(statuses.includes(429), `got ${statuses}`);
    assert.equal(statuses[0], 201);
  });

  test('without a network address a link cannot be built from loopback', async () => {
    const { alice } = await setup();
    const status = (await alice.request('/api/party')).json;
    assert.equal(status.active, false);
    assert.deepEqual(status.hours, [1, 2, 4, 8, 12]);
  });

  test('finding the network address', () => {
    assert.equal(lanAddress({ lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }] }), null);
    assert.equal(lanAddress({
      utun: [{ family: 'IPv6', address: 'fe80::1', internal: false }],
      en0: [{ family: 'IPv4', address: '203.0.113.9', internal: false }, { family: 'IPv4', address: '192.168.1.20', internal: false }],
    }), '192.168.1.20');
  });
});

describe('party mode on the network', () => {
  test('“only people on my network” turns away outside addresses, and can be switched off', async () => {
    const { alice, coax } = await setup({ TRUST_PROXY: '1' });
    const outsider = (token) => browser(coax.port, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    const closed = (await start(alice, { lanOnly: true })).token;
    const refused = await guestCall(outsider(), closed, '/state');
    assert.equal(refused.status, 403);
    assert.equal(refused.json.error.code, 'not-local');
    assert.equal((await outsider().request(`/party/${closed}`)).status, 403);
    const neighbour = browser(coax.port, { headers: { 'x-forwarded-for': '192.168.1.44' } });
    assert.equal((await guestCall(neighbour, closed, '/state')).status, 200);

    const open = (await start(alice, { lanOnly: false })).token;
    assert.equal((await guestCall(outsider(), open, '/state')).status, 200);
  });
});

describe('PartyHost', () => {
  const makeHost = (collected, { songs = {} } = {}) => {
    const added = [];
    const player = {
      song: null,
      playSongs: async (list) => { player.song = list[0]; added.push(['play', list[0].id]); },
      addToQueue: async (list) => { added.push(['add', list[0].id]); },
    };
    const timers = { set: () => 1, clear() {} };
    const remote = {
      status: async () => ({ active: true }),
      start: async () => ({ active: true }),
      stop: async () => ({ active: false }),
      collect: async () => collected.shift() ?? { active: true, requests: [] },
    };
    const host = new PartyHost({ remote, player, timers, loadSong: async (id) => songs[id] ?? { id } });
    return { host, added };
  };

  test('adds what guests ask for: the first starts playing, the rest queue up', async () => {
    const { host, added } = makeHost([{ active: true, requests: [{ id: 'a', by: 'Sam' }, { id: 'b' }] }]);
    const heard = [];
    host.on('request', (request) => heard.push(request.id));
    await host.start({});
    await host.poll();
    assert.deepEqual(added, [['play', 'a'], ['add', 'b']]);
    assert.deepEqual(heard, ['a', 'b']);
    assert.equal(host.recent.length, 2);
  });

  test('a song that cannot be loaded is skipped, and an ended party stops the polling', async () => {
    const { host, added } = makeHost([{ active: true, requests: [{ id: 'gone' }, { id: 'ok' }] }, { active: false, requests: [] }]);
    host.loadSong = async (id) => (id === 'gone' ? null : { id });
    await host.start({});
    await host.poll();
    assert.deepEqual(added, [['play', 'ok']]);
    await host.poll();
    assert.equal(host.state.active, false);
  });
});

describe('QR codes', () => {
  test('sizes follow the length, and the three finder patterns are there', () => {
    assert.equal(qrModules('a').length, 21);
    assert.equal(qrModules('http://192.168.1.20:8788/party/AbCdEfGhIjKlMnOpQrStUv').length, 33);
    const m = qrModules('hello');
    for (const [r, c] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]]) {
      assert.ok(m[r][c] && m[r][c + 6] && m[r + 6][c] && m[r + 6][c + 6], 'corner dark');
      assert.ok(!m[r + 1][c + 1] && m[r + 2][c + 2] && m[r + 3][c + 3], 'rings');
    }
    assert.ok(m[m.length - 8][8], 'the always-dark module');
    assert.deepEqual(qrModules('hello'), qrModules('hello'), 'the same every time');
  });

  test('draws an SVG with a quiet zone, and refuses what will not fit', () => {
    const svg = qrSvg('hello');
    assert.match(svg, /viewBox="0 0 29 29"/);
    assert.throws(() => qrModules('x'.repeat(300)), RangeError);
  });
});
