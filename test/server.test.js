import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { AUDIO, startFakeNavidrome } from './fake-navidrome.js';
import { browser, startCoax } from './helpers.js';

const alicePass = { username: 'alice', password: 'wonderland' };
const bobPass = { username: 'bob', password: 'builder' };

const starred = (response) => response.json.starred2.song.map((song) => song.id);
const onDisk = (dir) => Buffer.concat(readdirSync(dir).map((name) => readFileSync(join(dir, name)))).toString('latin1');

let fake;
let coax;
beforeEach(async () => {
  if (coax) await coax.stop();
  if (fake) await fake.close();
  fake = await startFakeNavidrome();
  coax = await startCoax({ NAVIDROME_URL: fake.url });
});
after(async () => {
  await coax.stop();
  await fake.close();
});

const signIn = async (credentials) => {
  const person = browser(coax.port);
  const response = await person.login(credentials);
  assert.equal(response.status, 200, response.buffer.toString());
  return person;
};

describe('login', () => {
  test('sets a protected cookie and hides nothing the client needs', async () => {
    const response = await browser(coax.port).login(alicePass);
    assert.equal(response.status, 200);
    assert.equal(response.json.username, 'alice');
    assert.match(response.headers['set-cookie'][0], /HttpOnly/);
    assert.match(response.headers['set-cookie'][0], /SameSite=Strict/);
    assert.doesNotMatch(response.buffer.toString(), /wonderland|"token"|"salt"/);
  });

  test('keeps the new sign-in when the browser still sends an old cookie', async () => {
    const person = await signIn(alicePass);
    // Signing in again, as someone would after the app sent them back to the form.
    assert.equal((await person.login(alicePass)).status, 200);
    assert.equal((await person.request('/api/session')).status, 200);
    assert.equal((await person.request('/api/rest/getStarred2')).status, 200);
  });

  test('accepts an API key and learns the username from it', async () => {
    const response = await browser(coax.port).login({ apiKey: 'nds_key_bob' });
    assert.equal(response.json.username, 'bob');
  });

  test('saves nothing when Navidrome says no', async () => {
    const person = browser(coax.port);
    const response = await person.login({ username: 'alice', password: 'guess' });
    assert.equal(response.status, 401);
    assert.equal(person.cookie, '');
    assert.doesNotMatch(onDisk(coax.dataDir), /alice/);
  });

  test('slows down repeated failures, before Navidrome would lock the user out', async () => {
    const person = browser(coax.port);
    for (let i = 0; i < 4; i++) await person.login({ username: 'alice', password: 'guess' });
    fake.state.requests.length = 0;
    const response = await person.login(alicePass);
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers['retry-after']) > 0);
    assert.equal(fake.state.requests.length, 0);
  });

  test('refuses a write that did not come from the app', async () => {
    const response = await browser(coax.port).request('/api/login', {
      method: 'POST', body: alicePass, headers: { 'x-coax': '' },
    });
    assert.equal(response.status, 403);
  });

  test('keeps credentials encrypted and session tokens hashed', async () => {
    const person = await signIn({ apiKey: 'nds_key_alice' });
    const stored = onDisk(coax.dataDir);
    assert.doesNotMatch(stored, /nds_key_alice/);
    assert.ok(!stored.includes(person.cookie.split('=')[1]));
  });
});

describe('one user cannot reach another', () => {
  test('favourites are each user’s own', async () => {
    const alice = await signIn(alicePass);
    const bob = await signIn(bobPass);
    await alice.post('/api/rest/star', { id: 'song-1' });
    await bob.post('/api/rest/star', { id: 'song-2' });
    assert.deepEqual(starred(await alice.request('/api/rest/getStarred2')), ['song-1']);
    assert.deepEqual(starred(await bob.request('/api/rest/getStarred2')), ['song-2']);
  });

  test('a request cannot name someone else’s credentials', async () => {
    const alice = await signIn(alicePass);
    await signIn(bobPass);
    fake.state.starred.bob.add('song-3');
    const response = await alice.request('/api/rest/getStarred2?u=bob&apiKey=nds_key_bob&p=builder');
    assert.deepEqual(starred(response), []);
    await alice.post('/api/rest/star', { id: 'song-1', u: 'bob', apiKey: 'nds_key_bob' });
    assert.deepEqual([...fake.state.starred.bob], ['song-3']);
  });

  test('a made-up cookie gets nothing', async () => {
    const stranger = browser(coax.port);
    stranger.cookie = 'coax_session=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    for (const path of ['/api/session', '/api/rest/getStarred2', '/api/stream/song-1', '/api/art/x']) {
      assert.equal((await stranger.request(path)).status, 401, path);
    }
  });

  test('logging out everywhere ends only your own sessions', async () => {
    const phone = await signIn(alicePass);
    const laptop = await signIn(alicePass);
    const bob = await signIn(bobPass);
    assert.equal((await phone.post('/api/logout-all')).status, 204);
    assert.equal((await laptop.request('/api/session')).status, 401);
    assert.equal((await bob.request('/api/session')).status, 200);
  });

  test('logging out ends that session on the server, not just in the browser', async () => {
    const alice = await signIn(alicePass);
    const copied = alice.cookie;
    await alice.post('/api/logout');
    alice.cookie = copied;
    assert.equal((await alice.request('/api/session')).status, 401);
  });
});

describe('proxy', () => {
  test('passes byte ranges through and drops upstream cookies', async () => {
    const alice = await signIn(alicePass);
    const response = await alice.request('/api/stream/song-1', { headers: { range: 'bytes=10-19' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers['content-range'], `bytes 10-19/${AUDIO.length}`);
    assert.deepEqual(response.buffer, AUDIO.subarray(10, 20));
    assert.equal(response.headers['set-cookie'], undefined);
  });

  test('turns a Subsonic error on a stream into an HTTP error', async () => {
    const alice = await signIn(alicePass);
    assert.equal((await alice.request('/api/stream/missing')).status, 404);
  });

  test('will not serve a web page as artwork', async () => {
    const alice = await signIn(alicePass);
    assert.equal((await alice.request('/api/art/evil')).status, 502);
    assert.equal((await alice.request('/api/art/fine')).headers['content-type'], 'image/png');
  });

  test('does not offer administration endpoints', async () => {
    const alice = await signIn(alicePass);
    for (const name of ['startScan', 'getUsers', 'deleteShare', 'download']) {
      assert.equal((await alice.request(`/api/rest/${name}`)).status, 404, name);
    }
    assert.equal((await alice.post('/api/rest/startScan')).status, 404);
    assert.equal((await alice.request('/api/rest/star?id=song-1')).status, 404);
  });

  test('forwards the total count of a list', async () => {
    const alice = await signIn(alicePass);
    assert.equal((await alice.request('/api/rest/getAlbumList2?type=newest')).headers['x-total-count'], '42');
  });

  test('forgets a credential Navidrome stops accepting, and does not retry it', async () => {
    const alice = await signIn(alicePass);
    fake.state.users.alice = 'changed';
    assert.equal((await alice.request('/api/rest/getStarred2')).status, 401);
    fake.state.requests.length = 0;
    assert.equal((await alice.request('/api/rest/getStarred2')).status, 401);
    assert.equal(fake.state.requests.length, 0);
  });
});

describe('deployment rules', () => {
  test('plain HTTP is only for this machine', async () => {
    const remote = browser(coax.port, { host: 'music.example.org' });
    assert.equal((await remote.login(alicePass)).status, 403);
    assert.equal((await remote.request('/')).status, 403);
  });

  test('a trusted proxy that terminated TLS is accepted and gets a Secure cookie', async () => {
    const proxied = await startCoax({ NAVIDROME_URL: fake.url, TRUST_PROXY: '1' });
    const person = browser(proxied.port, { host: 'music.example.org', headers: { 'x-forwarded-proto': 'https' } });
    const response = await person.login(alicePass);
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie'][0], /Secure/);
    await proxied.stop();
  });

  test('a locked installation ignores the server in the request', async () => {
    const response = await browser(coax.port).login({ ...alicePass, server: 'https://elsewhere.example' });
    assert.equal(response.json.server.url, fake.url);
  });

  test('an open installation will not connect to local addresses', async () => {
    const open = await startCoax();
    const response = await browser(open.port).login({ ...alicePass, server: fake.url });
    assert.equal(response.status, 400);
    assert.equal(response.json.error.code, 'address');
    await open.stop();
  });

  test('sessions survive a restart', async () => {
    const first = await startCoax({ NAVIDROME_URL: fake.url });
    const person = browser(first.port);
    await person.login(alicePass);
    await first.stop({ keepData: true });
    const second = createApp(loadConfig({ DATA_DIR: first.dataDir, NAVIDROME_URL: fake.url }));
    assert.equal(second.store.session(person.cookie.split('=')[1])?.username, 'alice');
    second.close();
    rmSync(first.dataDir, { recursive: true, force: true });
  });
});

test('asks for a new sign-in when the operator points the app at another server', async () => {
  const person = await signIn(alicePass);
  const moved = await startCoax({ NAVIDROME_URL: 'http://elsewhere.example:4533', DATA_DIR: coax.dataDir });
  try {
    const again = browser(moved.port);
    again.cookie = person.cookie;
    const session = await again.request('/api/session');
    // 401 is what sends the app to its login form.
    assert.equal(session.status, 401);
    assert.equal(session.json.code ?? session.json.error?.code, 'signed-out');
  } finally {
    await moved.stop();
  }
});
