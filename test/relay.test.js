import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { createAddressPolicy } from '../core/address-policy.js';
import { tokenFromPassword } from '../core/subsonic.js';
import { CLOSE } from '../ui/relay/protocol.js';
import { startFakeNavidrome } from './fake-navidrome.js';
import { device, join, playing, startRelay, wait } from './relay-helpers.js';

let fake;
let host;
const open = [];

const track = (d) => {
  open.push(d);
  return d;
};
const joined = async (options) => track(await join(host.port, options));
const asAlice = (extra = {}) => ({ cookie: host.signIn(fake.url, 'alice').cookie, ...extra });

beforeEach(async () => {
  fake = await startFakeNavidrome();
  host = await startRelay({ graceMs: 250, helloMs: 400, releaseMs: 250 });
});

afterEach(async () => {
  for (const d of open.splice(0)) d.close?.();
  await host.stop();
  await fake.close();
});

describe('relay: devices', () => {
  test('devices of one account see each other come and go', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const laptop = await joined({ id: 'laptop', name: 'Laptop', type: 'desktop', cookie });
    assert.deepEqual(laptop.welcome.devices.map((d) => d.name), ['Laptop']);
    assert.equal(laptop.welcome.username, 'alice');
    assert.equal(laptop.welcome.active, null);

    const phone = await joined({ id: 'phone', name: 'Phone', type: 'phone', cookie });
    assert.deepEqual(phone.welcome.devices.map((d) => d.id).sort(), ['laptop', 'phone']);
    const seen = await laptop.next((m) => m.t === 'devices' && m.devices.length === 2);
    assert.deepEqual(seen.devices.map((d) => d.type).sort(), ['desktop', 'phone']);

    phone.close();
    await laptop.next((m) => m.t === 'devices' && m.devices.length === 1);
  });

  test('a device that connects again replaces its old connection', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const first = await joined({ id: 'laptop', cookie });
    const second = await joined({ id: 'laptop', cookie });
    assert.equal((await first.closed).code, CLOSE.replaced);
    assert.equal(second.welcome.devices.length, 1);
    // The old socket going away must not remove the new one.
    await wait(50);
    assert.deepEqual(await second.settle(), []);
    assert.equal([...host.relay.rooms.values()][0].conns.size, 1);
  });

  test('a device can rename itself', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const laptop = await joined({ id: 'laptop', name: 'Old', cookie });
    const phone = await joined({ id: 'phone', cookie });
    laptop.send({ t: 'device', name: 'Study' });
    const update = await phone.next((m) => m.t === 'devices' && m.devices.some((d) => d.name === 'Study'));
    assert.equal(update.devices.length, 2);
  });

  test('one account is limited in how many devices it can have', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    for (let i = 0; i < 16; i++) await joined({ id: `d${i}`, cookie });
    const extra = track(await device(host.port, { id: 'one-too-many', cookie }));
    assert.equal((await extra.closed).code, CLOSE.full);
  });
});

describe('relay: following and controlling', () => {
  let cookie;
  let player;
  let remote;
  let third;

  beforeEach(async () => {
    cookie = host.signIn(fake.url, 'alice').cookie;
    player = await joined({ id: 'player', name: 'Player', cookie });
    remote = await joined({ id: 'remote', name: 'Remote', cookie });
    third = await joined({ id: 'third', name: 'Third', cookie });
    for (const d of [player, remote, third]) {
      await d.settle();
      d.inbox.length = 0;
    }
  });

  test('controllers follow the active device live', async () => {
    player.send({ t: 'claim', state: playing(['a', 'b', 'c'], { positionMs: 5000 }) });
    for (const d of [remote, third]) {
      assert.deepEqual(await d.next('active'), { t: 'active', deviceId: 'player', online: true });
      const state = await d.next('state');
      assert.equal(state.from, 'player');
      assert.deepEqual(state.state.queue, ['a', 'b', 'c']);
    }
    player.send({ t: 'position', positionMs: 9000, playing: true });
    const tick = await remote.next('position');
    assert.equal(tick.positionMs, 9000);
    player.send({ t: 'state', state: playing(['a', 'b', 'c'], { index: 2, playing: false }) });
    assert.equal((await remote.next('state')).state.index, 2);
  });

  test('only the active device may report state', async () => {
    player.send({ t: 'claim', state: playing(['a']) });
    await remote.next('state');
    await remote.next('active');
    remote.send({ t: 'state', state: playing(['x']) });
    const correction = await remote.next('active');
    assert.equal(correction.deviceId, 'player');
    assert.ok(!(await player.settle()).includes('state'), 'a non-player’s state was passed on');
  });

  test('a claim stops the previous player', async () => {
    player.send({ t: 'claim', state: playing(['a']) });
    await remote.next('state');
    remote.send({ t: 'claim', state: playing(['b']) });
    assert.deepEqual(await player.next('yield'), { t: 'yield', by: 'remote' });
    assert.equal((await third.next((m) => m.t === 'active' && m.deviceId === 'remote')).online, true);
  });

  test('commands reach only the playing device, with their arguments cleaned', async () => {
    player.send({ t: 'claim', state: playing(['a', 'b']) });
    await remote.next('state');
    remote.send({ t: 'command', ref: 'x1', cmd: 'seek', args: { positionMs: 12345.4, evil: '<script>' } });
    const got = await player.next('command');
    assert.deepEqual(got, { t: 'command', from: 'remote', ref: 'x1', cmd: 'seek', args: { positionMs: 12345 } });
    assert.ok(!(await third.settle()).includes('command'));

    player.send({ t: 'ack', to: 'remote', ref: 'x1', ok: true });
    assert.deepEqual(await remote.next('ack'), { t: 'ack', from: 'player', ref: 'x1', ok: true });
  });

  test('bad commands are refused to the sender and go nowhere', async () => {
    player.send({ t: 'claim', state: playing(['a']) });
    await remote.next('state');
    remote.send({ t: 'command', ref: 'r1', cmd: 'format-disk', args: {} });
    assert.equal((await remote.next('error')).code, 'bad-command');
    remote.send({ t: 'command', ref: 'r2', cmd: 'seek', args: { positionMs: 'later' } });
    assert.equal((await remote.next('error')).ref, 'r2');
    remote.send({ t: 'command', ref: 'r3', cmd: 'pause', to: 'third' });
    assert.equal((await remote.next('error')).code, 'not-active');
    assert.ok(!(await player.settle()).includes('command'));
  });

  test('commands with nothing playing say so', async () => {
    remote.send({ t: 'command', ref: 'r1', cmd: 'play', args: {} });
    assert.equal((await remote.next('error')).code, 'no-active-device');
  });
});

describe('relay: transfer', () => {
  let cookie;
  let player;
  let remote;
  let watcher;

  beforeEach(async () => {
    cookie = host.signIn(fake.url, 'alice').cookie;
    player = await joined({ id: 'player', cookie });
    remote = await joined({ id: 'remote', cookie });
    watcher = await joined({ id: 'watcher', cookie, canPlay: false });
    player.send({ t: 'claim', state: playing(['a', 'b', 'c'], { index: 1, positionMs: 10_000 }) });
    await remote.next('state');
    await watcher.next('state');
    for (const d of [player, remote, watcher]) {
      await d.settle();
      d.inbox.length = 0;
    }
  });

  test('playback moves to another device at the position it reports', async () => {
    remote.send({ t: 'transfer', to: 'remote', ref: 't1' });
    const release = await player.next('release');
    player.send({ t: 'released', ref: release.ref, state: playing(['a', 'b', 'c'], { index: 1, positionMs: 42_000, playing: false }) });

    const take = await remote.next('take');
    assert.equal(take.state.positionMs, 42_000);
    assert.equal(take.state.index, 1);
    assert.deepEqual(take.state.queue, ['a', 'b', 'c']);
    assert.equal(take.play, false);
    assert.equal((await player.next('yield')).by, 'remote');
    assert.equal((await watcher.next('active')).deviceId, 'remote');
    assert.deepEqual(await remote.next('ack'), { t: 'ack', ref: 't1', ok: true });
  });

  test('a device can be told to keep playing or start paused', async () => {
    remote.send({ t: 'transfer', to: 'remote', play: true });
    const release = await player.next('release');
    player.send({ t: 'released', ref: release.ref, state: playing(['a'], { playing: false, positionMs: 1000 }) });
    assert.equal((await remote.next('take')).play, true);
  });

  test('if the old device does not answer, the relay estimates where it got to', async () => {
    await wait(300);
    remote.send({ t: 'transfer', to: 'remote' });
    await player.next('release');
    const take = await remote.next('take');
    assert.equal(take.state.queue.length, 3);
    assert.ok(take.state.positionMs >= 10_300, `estimated ${take.state.positionMs}`);
    assert.equal(take.play, true);
    await player.next('yield');
  });

  test('a controller can start playback on a device from its own queue', async () => {
    watcher.send({ t: 'transfer', to: 'remote', state: playing(['x', 'y'], { positionMs: 3000, playing: false }), play: true });
    const release = await player.next('release');
    player.send({ t: 'released', ref: release.ref, state: playing(['a'], { positionMs: 99 }) });
    const take = await remote.next('take');
    assert.deepEqual(take.state.queue, ['x', 'y']);
    assert.equal(take.state.positionMs, 3000);
  });

  test('devices that cannot play, or are gone, cannot be the target', async () => {
    remote.send({ t: 'transfer', to: 'watcher', ref: 'a' });
    assert.equal((await remote.next('error')).code, 'cannot-play');
    remote.send({ t: 'transfer', to: 'nobody', ref: 'b' });
    assert.equal((await remote.next('error')).code, 'device-offline');
    assert.deepEqual(await player.settle(), []);
  });

  test('two quick transfers are handled one after the other', async () => {
    remote.send({ t: 'transfer', to: 'remote', ref: 't1' });
    const release = await player.next('release');
    player.send({ t: 'released', ref: release.ref, state: playing(['a', 'b', 'c'], { positionMs: 7000 }) });
    await remote.next('take');
    remote.send({ t: 'transfer', to: 'player', ref: 't2' });
    const second = await remote.next('release');
    remote.send({ t: 'released', ref: second.ref, state: playing(['a', 'b', 'c'], { positionMs: 8000 }) });
    assert.equal((await player.next('take')).state.positionMs, 8000);
  });
});

describe('relay: losing and regaining connection', () => {
  test('the playing device keeps its place for a while, then lets go', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const player = await joined({ id: 'player', cookie });
    const remote = await joined({ id: 'remote', cookie });
    player.send({ t: 'claim', state: playing(['a', 'b'], { positionMs: 5000 }) });
    await remote.next('state');

    player.ws.terminate();
    const gone = await remote.next((m) => m.t === 'active' && m.online === false);
    assert.equal(gone.deviceId, 'player');
    remote.send({ t: 'command', cmd: 'pause' });
    assert.equal((await remote.next('error')).code, 'device-offline');

    const cleared = await remote.next((m) => m.t === 'active' && m.deviceId === null, 1500);
    assert.equal(cleared.online, false);
  });

  test('a device that comes back in time is still the player, paused where it was', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const player = await joined({ id: 'player', cookie });
    const remote = await joined({ id: 'remote', cookie });
    player.send({ t: 'claim', state: playing(['a', 'b'], { positionMs: 5000 }) });
    await remote.next('state');
    player.ws.terminate();
    await remote.next((m) => m.t === 'active' && m.online === false);

    const back = await joined({ id: 'player', cookie });
    assert.equal(back.welcome.active.deviceId, 'player');
    assert.equal(back.welcome.active.online, true);
    assert.deepEqual(back.welcome.active.state.queue, ['a', 'b']);
    assert.equal(back.welcome.active.state.playing, false);
    await remote.next((m) => m.t === 'active' && m.online === true);
    await wait(350);
    assert.equal(back.inbox.some((m) => m.t === 'active' && m.deviceId === null), false);
  });

  test('a newcomer learns what is playing', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const player = await joined({ id: 'player', cookie });
    player.send({ t: 'claim', state: playing(['a', 'b'], { index: 1, positionMs: 8000 }) });
    await wait(30);
    const late = await joined({ id: 'late', cookie });
    assert.equal(late.welcome.active.deviceId, 'player');
    assert.equal(late.welcome.active.state.index, 1);
    assert.equal(typeof late.welcome.now, 'number');
    assert.equal(typeof late.welcome.active.at, 'number');
  });

  test('an account with no devices is forgotten after a while', async () => {
    await host.stop();
    host = await startRelay({ keepMs: 100 });
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const d = await joined({ id: 'one', cookie });
    assert.equal(host.relay.rooms.size, 1);
    d.close();
    await wait(300);
    assert.equal(host.relay.rooms.size, 0);
  });
});

describe('relay: people cannot reach each other', () => {
  test('another account never sees or controls these devices', async () => {
    const aliceCookie = host.signIn(fake.url, 'alice').cookie;
    const bobCookie = host.signIn(fake.url, 'bob').cookie;
    const a1 = await joined({ id: 'a1', name: 'Alice laptop', cookie: aliceCookie });
    const b1 = await joined({ id: 'b1', name: 'Bob laptop', cookie: bobCookie });
    assert.deepEqual(b1.welcome.devices.map((d) => d.name), ['Bob laptop']);
    assert.equal(b1.welcome.active, null);

    b1.inbox.length = 0;
    a1.send({ t: 'claim', state: playing(['secret-song'], { positionMs: 1000 }) });
    await a1.settle();
    await wait(50);
    assert.deepEqual(await b1.settle(), []);

    b1.send({ t: 'command', cmd: 'pause' });
    assert.equal((await b1.next('error')).code, 'no-active-device');
    b1.send({ t: 'transfer', to: 'a1', ref: 'x' });
    assert.equal((await b1.next('error')).code, 'device-offline');
    b1.send({ t: 'ack', to: 'a1', ref: 'x' });
    assert.deepEqual((await a1.settle()).filter((type) => type !== 'active'), []);
    await wait(30);
    assert.ok(!JSON.stringify([...b1.inbox]).includes('Alice'), 'Bob heard about Alice’s devices');

    // Even a device that picks the same id lands in its own account.
    const impostor = await joined({ id: 'a1', name: 'Impostor', cookie: bobCookie });
    assert.equal(impostor.welcome.active, null);
    assert.deepEqual(impostor.welcome.devices.map((d) => d.name).sort(), ['Bob laptop', 'Impostor']);
    assert.equal(a1.ws.readyState, a1.ws.OPEN);
  });

  test('the same username on another server is another account', async () => {
    const other = await startFakeNavidrome();
    try {
      const mine = await joined({ id: 'a', cookie: host.signIn(fake.url, 'alice').cookie });
      const theirs = await joined({ id: 'b', cookie: host.signIn(other.url, 'alice').cookie });
      assert.equal(theirs.welcome.devices.length, 1);
      theirs.inbox.length = 0;
      mine.send({ t: 'claim', state: playing(['a']) });
      await mine.settle();
      await wait(50);
      assert.deepEqual(await theirs.settle(), []);
    } finally {
      await other.close();
    }
  });

  test('when the server is locked, the same account is one account whatever address it came by', async () => {
    await host.stop();
    host = await startRelay({ policy: createAddressPolicy({ lockedUrl: fake.url, allowLocal: true }) });
    const one = await joined({ id: 'one', cookie: host.signIn(fake.url, 'Alice').cookie });
    const two = await joined({ id: 'two', cookie: host.signIn(fake.url, 'alice').cookie });
    assert.equal(two.welcome.devices.length, 2);
    assert.equal(one.welcome.username, 'Alice');
  });
});

describe('relay: signing in with a Navidrome login', () => {
  const password = (user, word) => ({ username: user, ...tokenFromPassword(word) });

  test('a desktop or phone app joins with its login, and shares a room with the web app', async () => {
    const web = await joined({ id: 'web', cookie: host.signIn(fake.url, 'alice').cookie });
    const desktop = await joined({ id: 'desk', auth: { server: fake.url, ...password('alice', 'wonderland') } });
    assert.deepEqual(desktop.welcome.devices.map((d) => d.id).sort(), ['desk', 'web']);
    const phone = await joined({ id: 'phone', auth: { server: fake.url, apiKey: 'nds_key_alice' } });
    assert.equal(phone.welcome.devices.length, 3);
    assert.equal(web.welcome.username, 'alice');
  });

  test('a login for someone else is a different room', async () => {
    await joined({ id: 'a', auth: { server: fake.url, ...password('alice', 'wonderland') } });
    const bob = await joined({ id: 'b', auth: { server: fake.url, ...password('bob', 'builder') } });
    assert.equal(bob.welcome.devices.length, 1);
  });

  test('wrong or missing logins are refused and the socket is closed', async () => {
    for (const auth of [
      { server: fake.url, ...password('alice', 'nope') },
      { server: fake.url, apiKey: 'nds_key_nobody' },
      { server: fake.url, username: 'alice' },
      { server: fake.url },
      'alice',
      undefined,
    ]) {
      const d = track(await device(host.port, { id: 'x', auth }));
      assert.equal((await d.next('error')).code, 'unauthorized');
      assert.equal((await d.closed).code, CLOSE.unauthorized);
    }
  });

  test('a server the operator has not allowed is not contacted', async () => {
    await host.stop();
    host = await startRelay({ policy: createAddressPolicy({ lockedUrl: fake.url, allowLocal: true }) });
    // With the server locked the address a client names is ignored, so a
    // client cannot point the relay anywhere else.
    const d = await joined({ id: 'x', auth: { server: 'http://169.254.169.254', ...password('alice', 'wonderland') } });
    assert.equal(d.welcome.username, 'alice');
    await host.stop();
    host = await startRelay({ policy: createAddressPolicy({}) });
    const refused = track(await device(host.port, { id: 'y', auth: { server: 'http://169.254.169.254', ...password('alice', 'x') } }));
    assert.equal((await refused.closed).code, CLOSE.unauthorized);
  });

  test('repeated wrong passwords are slowed down', async () => {
    for (let i = 0; i < 4; i++) {
      const d = track(await device(host.port, { id: 'x', auth: { server: fake.url, ...password('alice', 'wrong') } }));
      assert.match((await d.next('error')).message, /did not accept/);
    }
    const blocked = track(await device(host.port, { id: 'x', auth: { server: fake.url, ...password('alice', 'wonderland') } }));
    assert.match((await blocked.next('error')).message, /Too many/);
  });

  test('a checked login is remembered briefly instead of asking Navidrome every time', async () => {
    const auth = { server: fake.url, ...password('alice', 'wonderland') };
    await joined({ id: 'one', auth });
    const before = fake.state.requests.length;
    await joined({ id: 'two', auth });
    assert.equal(fake.state.requests.length, before);
  });
});

describe('relay: connection rules', () => {
  test('only the relay path upgrades', async () => {
    const WebSocket = (await import('ws')).WebSocket;
    const status = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${host.port}/elsewhere`);
      ws.on('unexpected-response', (req, res) => resolve(res.statusCode));
      ws.on('error', () => {});
    });
    assert.equal(status, 404);
  });

  test('away from this machine HTTPS is required', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const plain = await device(host.port, { id: 'x', cookie, headers: { host: 'coax.example.com' } });
    assert.equal(plain.refused, 403);
    const proxied = track(await device(host.port, { id: 'x', cookie, headers: { host: 'coax.example.com', 'x-forwarded-proto': 'https' } }));
    // Only believed when the operator said a proxy is in front.
    assert.equal(proxied.refused, 403);

    await host.stop();
    host = await startRelay({ trustProxy: 1 });
    const behind = await joined({
      id: 'x', cookie: host.signIn(fake.url, 'alice').cookie, headers: { host: 'coax.example.com', 'x-forwarded-proto': 'https' },
    });
    assert.equal(behind.welcome.devices.length, 1);
  });

  test('a page on another site cannot use someone’s cookie', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const evil = await device(host.port, { id: 'x', cookie, headers: { origin: 'https://evil.example' } });
    assert.equal(evil.refused, 403);
    const same = await joined({ id: 'x', cookie, headers: { origin: `http://127.0.0.1:${host.port}` } });
    assert.equal(same.welcome.devices.length, 1);
  });

  test('without a cookie or login nothing is allowed', async () => {
    const d = track(await device(host.port, { id: 'x' }));
    assert.equal((await d.next('error')).code, 'unauthorized');
    assert.equal((await d.closed).code, CLOSE.unauthorized);
  });

  test('signing out ends the connection', async () => {
    await host.stop();
    host = await startRelay({ recheckMs: 80 });
    const { cookie, token } = host.signIn(fake.url, 'alice');
    const d = await joined({ id: 'x', cookie });
    host.sessions.delete(token);
    assert.equal((await d.closed).code, CLOSE.unauthorized);
  });
});

describe('relay: bad input', () => {
  test('nothing works before hello, and hello has to come in time', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const eager = track(await device(host.port, { id: 'x', cookie, hello: false }));
    eager.send({ t: 'claim', state: playing(['a']) });
    assert.equal((await eager.closed).code, CLOSE.protocol);

    const silent = track(await device(host.port, { id: 'y', cookie, hello: false }));
    assert.equal((await silent.closed).code, CLOSE.protocol);
  });

  test('a different protocol version or a missing device is refused', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const old = track(await device(host.port, { id: 'x', cookie, v: 99 }));
    assert.equal((await old.closed).code, CLOSE.protocol);
    const nameless = track(await device(host.port, { id: 'x', cookie, hello: false }));
    nameless.send({ t: 'hello', v: 1 });
    assert.equal((await nameless.closed).code, CLOSE.protocol);
  });

  test('rubbish is answered a few times, then dropped', async () => {
    const d = await joined({ id: 'x', cookie: host.signIn(fake.url, 'alice').cookie });
    d.sendRaw('{not json');
    assert.equal((await d.next('error')).code, 'bad-message');
    d.send({ t: 'who-knows' });
    assert.equal((await d.next('error')).code, 'unknown-message');
    d.send({ t: 'constructor' });
    assert.equal((await d.next('error')).code, 'unknown-message');
    for (let i = 0; i < 6; i++) d.sendRaw('[]');
    assert.equal((await d.closed).code, CLOSE.protocol);
  });

  test('binary frames and very large messages close the connection', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const binary = await joined({ id: 'x', cookie });
    binary.sendRaw(Buffer.from([1, 2, 3]));
    assert.equal((await binary.closed).code, CLOSE.protocol);
    const big = await joined({ id: 'y', cookie });
    big.sendRaw(JSON.stringify({ t: 'state', pad: 'x'.repeat(600 * 1024) }));
    assert.equal((await big.closed).code, 1009);
  });

  test('a flood of messages is cut off', async () => {
    const d = await joined({ id: 'x', cookie: host.signIn(fake.url, 'alice').cookie });
    for (let i = 0; i < 200; i++) d.send({ t: 'ping' });
    assert.equal((await d.closed).code, CLOSE.rate);
  });

  test('a message with a prototype key does not poison anything', async () => {
    const cookie = host.signIn(fake.url, 'alice').cookie;
    const d = await joined({ id: 'x', cookie });
    const e = await joined({ id: 'y', cookie });
    d.sendRaw('{"t":"claim","state":{"queue":["a"],"index":0,"positionMs":0,"__proto__":{"playing":true},"constructor":{"x":1}}}');
    await e.next('state');
    assert.equal({}.playing, undefined);
    e.send({ t: 'command', cmd: 'pause', args: { __proto__: { polluted: 1 } } });
    await d.next('command');
    assert.equal({}.polluted, undefined);
  });
});

describe('relay: desktop bridge', () => {
  let desktop;

  afterEach(async () => {
    await desktop?.stop();
    desktop = undefined;
  });

  async function bridged(relay) {
    desktop ??= await startRelay({ bridge: (account) => account.relay });
    return desktop.signIn(fake.url, 'alice', {
      relay,
      auth: { username: 'alice', ...tokenFromPassword('wonderland') },
    }).cookie;
  }

  test('the desktop backend joins a remote relay with its own login', async () => {
    const web = await joined({ id: 'web', name: 'Web', cookie: host.signIn(fake.url, 'alice').cookie });
    const cookie = await bridged(`http://127.0.0.1:${host.port}`);
    // The interface sends no password; the backend adds it.
    const app = track(await join(desktop.port, { id: 'desk', name: 'Desktop', type: 'desktop', cookie }));
    assert.deepEqual(app.welcome.devices.map((d) => d.id).sort(), ['desk', 'web']);
    await web.next((m) => m.t === 'devices' && m.devices.length === 2);

    web.send({ t: 'claim', state: playing(['a', 'b'], { positionMs: 2000 }) });
    assert.deepEqual((await app.next('state')).state.queue, ['a', 'b']);
    app.send({ t: 'command', cmd: 'next' });
    assert.equal((await web.next('command')).cmd, 'next');
  });

  test('a relay that does not like the login closes the connection the same way', async () => {
    desktop = await startRelay({ bridge: (account) => account.relay });
    const { cookie } = desktop.signIn(fake.url, 'alice', {
      relay: `http://127.0.0.1:${host.port}`,
      auth: { username: 'alice', ...tokenFromPassword('changed') },
    });
    const app = track(await device(desktop.port, { id: 'desk', cookie }));
    assert.equal((await app.closed).code, CLOSE.unauthorized);
  });

  test('with no relay address, or one that is down, it says so', async () => {
    const noAddress = await bridged('');
    const none = track(await device(desktop.port, { id: 'a', cookie: noAddress }));
    assert.equal((await none.closed).code, CLOSE.protocol);

    const down = track(await device(desktop.port, { id: 'b', cookie: await bridged('http://127.0.0.1:1') }));
    assert.equal((await down.closed).code, CLOSE.unreachable);
  });
});
