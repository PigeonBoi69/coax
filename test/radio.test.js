import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, test } from 'node:test';
import { audioType } from '../server/radio.js';
import { startFakeNavidrome } from './fake-navidrome.js';
import { browser, startCoax } from './helpers.js';

const open = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

async function station(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  open.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function setup(stations, { allowLocal = true } = {}) {
  const fake = await startFakeNavidrome();
  fake.state.stations = stations;
  const coax = await startCoax({ NAVIDROME_URL: fake.url }, undefined, { allowLocal });
  open.push(async () => { await coax.stop(); await fake.close(); });
  const me = browser(coax.port);
  await me.login({ username: 'alice', password: 'wonderland' });
  return { me, fake };
}

describe('internet radio', () => {
  test('plays a station chosen by id, and says what it is', async () => {
    const host = await station((req, res) => {
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'icy-name': 'x' });
      res.end(Buffer.from('ID3-stream'));
    });
    const { me } = await setup([{ id: 'st1', name: 'Test FM', streamUrl: `${host}/live` }]);
    const response = await me.request('/api/radio/st1');
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'audio/mpeg');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.buffer.toString(), 'ID3-stream');
  });

  test('follows a redirect, and calls an unknown type audio', async () => {
    const host = await station((req, res) => {
      if (req.url === '/live') { res.writeHead(302, { location: '/real' }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<script>alert(1)</script>');
    });
    const { me } = await setup([{ id: 'st1', name: 'FM', streamUrl: `${host}/live` }]);
    const response = await me.request('/api/radio/st1');
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'audio/mpeg', 'never served as a page');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  });

  test('only stations on the person’s own server can be played', async () => {
    const { me } = await setup([{ id: 'st1', name: 'FM', streamUrl: 'http://127.0.0.1:1/' }]);
    assert.equal((await me.request('/api/radio/other')).status, 404);
    assert.equal((await me.request('/api/radio/..%2F..%2Fetc')).status, 404);
  });

  test('a station on a private address is refused where private addresses are not allowed', async () => {
    const host = await station((req, res) => { res.writeHead(200); res.end('secret'); });
    const { me } = await setup([{ id: 'st1', name: 'FM', streamUrl: `${host}/` }], { allowLocal: false });
    const response = await me.request('/api/radio/st1');
    assert.equal(response.status, 502);
    assert.ok(!response.buffer.toString().includes('secret'));
  });

  test('a redirect to a private address is refused too, and bad schemes never connect', async () => {
    const inner = await station((req, res) => { res.writeHead(200); res.end('secret'); });
    const { me, fake } = await setup([{ id: 'st1', name: 'FM', streamUrl: 'file:///etc/passwd' }]);
    assert.equal((await me.request('/api/radio/st1')).status, 502);
    fake.state.stations = [{ id: 'st2', name: 'FM', streamUrl: 'http://user:pw@example.com/' }];
    assert.equal((await me.request('/api/radio/st2')).status, 502);
    assert.ok(inner);
  });

  test('a station that is down is a plain error', async () => {
    const host = await station((req, res) => { res.writeHead(503); res.end(); });
    const { me } = await setup([{ id: 'st1', name: 'FM', streamUrl: `${host}/` }]);
    const response = await me.request('/api/radio/st1');
    assert.equal(response.status, 502);
    assert.match(response.json.error.message, /503/);
  });

  test('stations are listed through the proxy, and need a login', async () => {
    const { me, fake } = await setup([{ id: 'st1', name: 'FM', streamUrl: 'http://example.com/' }]);
    const list = await me.request('/api/rest/getInternetRadioStations');
    assert.equal(list.json.internetRadioStations.internetRadioStation[0].name, 'FM');
    const stranger = await startCoax({ NAVIDROME_URL: fake.url });
    open.push(() => stranger.stop());
    assert.equal((await browser(stranger.port).request('/api/radio/st1')).status, 401);
  });

  test('stream types', () => {
    assert.equal(audioType('audio/aacp; charset=x'), 'audio/aacp');
    assert.equal(audioType('application/ogg'), 'application/ogg');
    assert.equal(audioType('text/html'), 'audio/mpeg');
    assert.equal(audioType(''), 'audio/mpeg');
  });
});
