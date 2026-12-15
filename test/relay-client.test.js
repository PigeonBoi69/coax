import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { RelayClient, statusText } from '../ui/relay/client.js';
import { CLOSE } from '../ui/relay/protocol.js';

class FakeSocket {
  static all = [];
  readyState = 0;
  sent = [];
  closed = false;
  constructor(url) {
    this.url = url;
    FakeSocket.all.push(this);
  }

  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; this.readyState = 3; }
  // What the network does:
  opens() { this.readyState = 1; this.onopen?.(); }
  says(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  dies(code = 1006, reason = '') { this.readyState = 3; this.onclose?.({ code, reason }); }
}

function fakeClock() {
  let time = 1_000_000;
  let next = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout: (fn, ms) => { timers.set(next, { fn, at: time + ms }); return next++; },
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      const until = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
      }
      time = until;
    },
    pending: () => timers.size,
  };
}

const welcome = (now) => ({ t: 'welcome', v: 1, deviceId: 'me', now, devices: [], active: null });
let clock;

function make() {
  const client = new RelayClient({
    device: () => ({ id: 'me', name: 'Me', type: 'web', canPlay: true }),
    url: 'ws://relay/relay',
    open: (url) => new FakeSocket(url),
    clock,
  });
  return client;
}

const last = () => FakeSocket.all.at(-1);

beforeEach(() => {
  FakeSocket.all = [];
  clock = fakeClock();
});

describe('relay client', () => {
  test('says hello when the socket opens and is online after the welcome', () => {
    const client = make();
    const seen = [];
    client.on('status', (status) => seen.push(status));
    client.start();
    assert.equal(client.status, 'connecting');
    last().opens();
    assert.deepEqual(last().sent, [{ t: 'hello', v: 1, device: { id: 'me', name: 'Me', type: 'web', canPlay: true } }]);
    last().says(welcome(clock.now() + 500));
    assert.equal(client.status, 'online');
    assert.equal(client.clockOffset, 500);
    assert.deepEqual(seen, ['connecting', 'online']);
  });

  test('messages are passed on by type', () => {
    const client = make();
    const heard = [];
    client.on('state', (m) => heard.push(m.from));
    client.start();
    last().opens();
    last().says(welcome(clock.now()));
    last().says({ t: 'state', from: 'x' });
    last().onmessage({ data: 'not json' });
    last().says({ nope: 1 });
    assert.deepEqual(heard, ['x']);
  });

  test('send only works once joined', () => {
    const client = make();
    client.start();
    assert.equal(client.send({ t: 'x' }), false);
    last().opens();
    assert.equal(client.send({ t: 'x' }), false);
    last().says(welcome(clock.now()));
    assert.equal(client.send({ t: 'x' }), true);
    assert.deepEqual(last().sent.at(-1), { t: 'x' });
  });

  test('a lost connection is retried with growing gaps, and starts over after a success', () => {
    const client = make();
    client.start();
    const gaps = [];
    for (let i = 0; i < 4; i++) {
      last().dies();
      assert.equal(client.status, 'waiting');
      const before = FakeSocket.all.length;
      let waited = 0;
      while (FakeSocket.all.length === before) {
        clock.advance(100);
        waited += 100;
        assert.ok(waited < 60_000);
      }
      gaps.push(waited);
    }
    assert.ok(gaps[0] <= 1300 && gaps[3] >= 5000, gaps.join(','));
    last().opens();
    last().says(welcome(clock.now()));
    last().dies();
    let waited = 0;
    const count = FakeSocket.all.length;
    while (FakeSocket.all.length === count) {
      clock.advance(100);
      waited += 100;
    }
    assert.ok(waited <= 1300, 'backoff reset');
  });

  test('a login the relay refused is not tried again by itself', () => {
    const client = make();
    client.start();
    last().opens();
    last().dies(CLOSE.unauthorized, 'Not signed in.');
    assert.equal(client.status, 'refused');
    clock.advance(10 * 60_000);
    assert.equal(FakeSocket.all.length, 1);
    assert.match(statusText(client), /Not signed in/);
    client.retry();
    assert.equal(FakeSocket.all.length, 2);
  });

  test('a desktop with no relay address says so and stays quiet', () => {
    const client = make();
    client.start();
    last().dies(CLOSE.protocol, 'Enter the relay address in Settings, Devices.');
    assert.equal(client.status, 'unconfigured');
    clock.advance(10 * 60_000);
    assert.equal(FakeSocket.all.length, 1);
  });

  test('another window taking over this device stops the retries', () => {
    const client = make();
    client.start();
    last().opens();
    last().says(welcome(clock.now()));
    last().dies(CLOSE.replaced);
    assert.equal(client.status, 'replaced');
    clock.advance(60_000);
    assert.equal(FakeSocket.all.length, 1);
  });

  test('a relay that never answers the hello is given up on', () => {
    const client = make();
    client.start();
    last().opens();
    clock.advance(12_100);
    assert.equal(client.status, 'waiting');
    assert.equal(FakeSocket.all[0].closed, true);
    clock.advance(2000);
    assert.equal(FakeSocket.all.length, 2);
  });

  test('a dead connection is noticed by the heartbeat', () => {
    const client = make();
    client.start();
    last().opens();
    last().says(welcome(clock.now()));
    clock.advance(25_000);
    assert.deepEqual(last().sent.at(-1), { t: 'ping' });
    clock.advance(8050);
    assert.equal(client.status, 'waiting');
    clock.advance(2000);
    assert.equal(FakeSocket.all.length, 2);
  });

  test('an answered ping keeps it alive and improves the clock', () => {
    const client = make();
    client.start();
    last().opens();
    last().says(welcome(clock.now() + 1000));
    clock.advance(25_000);
    const sentAt = clock.now();
    clock.advance(40);
    last().says({ t: 'pong', now: sentAt + 20 + 1200 });
    clock.advance(20_000);
    assert.equal(client.status, 'online');
    assert.equal(client.clockOffset, 1200);
  });

  test('waking up checks a connection that looks open, and retries one that is waiting', () => {
    const client = make();
    client.start();
    last().opens();
    last().says(welcome(clock.now()));
    client.wake();
    assert.deepEqual(last().sent.at(-1), { t: 'ping' });
    clock.advance(8050);
    assert.equal(client.status, 'waiting');
    client.wake();
    assert.equal(FakeSocket.all.length, 2);
    assert.equal(client.status, 'connecting');
  });

  test('stop closes the socket and does not come back', () => {
    const client = make();
    client.start();
    last().opens();
    last().says(welcome(clock.now()));
    client.stop();
    assert.equal(FakeSocket.all[0].closed, true);
    assert.equal(client.status, 'idle');
    clock.advance(120_000);
    assert.equal(FakeSocket.all.length, 1);
    assert.equal(clock.pending(), 0);
  });

  test('the address follows the page', () => {
    assert.equal(RelayClient.sameOriginUrl({ protocol: 'https:', host: 'coax.example.com' }), 'wss://coax.example.com/relay');
    assert.equal(RelayClient.sameOriginUrl({ protocol: 'http:', host: 'localhost:8787' }), 'ws://localhost:8787/relay');
  });
});
