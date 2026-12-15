import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { DEFAULTS, sanitizeSettings } from '../ui/settings/schema.js';
import { AUDIO, startFakeNavidrome } from './fake-navidrome.js';
import { browser, startCoax } from './helpers.js';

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

const save = (person, settings) => person.request('/api/settings', { method: 'PUT', body: { settings } });
const load = async (person) => (await person.request('/api/settings')).json.settings;

describe('settings', () => {
  test('are private to the account that saved them', async () => {
    await save(alice, { theme: 'retro' });
    assert.equal((await load(alice)).theme, 'retro');
    assert.equal(await load(bob), null);

    await save(bob, { theme: 'light' });
    assert.equal((await load(alice)).theme, 'retro');
    assert.equal((await load(bob)).theme, 'light');
  });

  test('need a session, and a request made by the app', async () => {
    assert.equal((await browser(coax.port).request('/api/settings')).status, 401);
    const forged = await alice.request('/api/settings', {
      method: 'PUT', body: { settings: {} }, headers: { 'x-coax': '' },
    });
    assert.equal(forged.status, 403);
  });

  test('are cleaned before they are stored', async () => {
    const response = await save(alice, {
      theme: '<script>',
      density: 'compact',
      custom: { '--accent': '#ff0000', '--bg': 'url(https://example.com/x)', '--evil': '#000000' },
      quality: { remote: { mode: 'mp3', bitRate: 12345 } },
      password: 'should not be kept',
    });
    assert.deepEqual(response.json.settings, {
      ...DEFAULTS,
      density: 'compact',
      custom: { '--accent': '#ff0000' },
      quality: { lan: DEFAULTS.quality.lan, remote: { mode: 'mp3', bitRate: DEFAULTS.quality.remote.bitRate } },
    });
  });

  test('cope with nothing at all', () => {
    assert.deepEqual(sanitizeSettings(undefined), { ...DEFAULTS });
  });
});

describe('transcoding through the proxy', () => {
  const client = { name: 'Coax', maxAudioBitrate: 128000 };

  test('asks Navidrome with the listener\'s own credentials and hands back the decision', async () => {
    const response = await alice.post('/api/transcode/decision', { id: 'song-1', client });
    assert.equal(response.status, 200);
    assert.equal(response.json.transcodeParams, 'signed-for-song-1');

    const sent = fake.state.requests.findLast((r) => r.endpoint === 'getTranscodeDecision');
    assert.equal(sent.params.get('u'), 'alice');
    assert.equal(sent.params.get('mediaType'), 'song');
    assert.deepEqual(sent.json, client);
  });

  test('relays the converted stream and reports an expired decision', async () => {
    const stream = await alice.request('/api/transcode/stream/song-1?transcodeParams=abc&offset=12');
    assert.equal(stream.status, 200);
    assert.deepEqual(stream.buffer, AUDIO);
    const sent = fake.state.requests.findLast((r) => r.endpoint === 'getTranscodeStream');
    assert.equal(sent.params.get('offset'), '12');

    const stale = await alice.request('/api/transcode/stream/song-1?transcodeParams=stale');
    assert.equal(stale.status, 410);
  });

  test('is closed to anyone who is not signed in', async () => {
    const stranger = browser(coax.port);
    assert.equal((await stranger.post('/api/transcode/decision', { id: 'song-1', client })).status, 401);
    assert.equal((await stranger.request('/api/transcode/stream/song-1?transcodeParams=abc')).status, 401);
  });

  test('says whether the listener is on the local network', async () => {
    assert.equal((await alice.request('/api/session')).json.network, 'lan');
  });
});
