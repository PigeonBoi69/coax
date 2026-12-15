import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

class FakeAudio extends EventTarget {
  paused = true;
  currentTime = 0;
  duration = Number.NaN;
  ended = false;
  src = '';
  getAttribute(name) { return name === 'src' ? this.src || null : null; }
  removeAttribute() { this.src = ''; }
  canPlayType() { return 'maybe'; }
  load() {}
  play() { this.paused = false; queueMicrotask(() => this.dispatchEvent(new Event('playing'))); return Promise.resolve(); }
  pause() { if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')); } }
}

globalThis.Audio = FakeAudio;
globalThis.addEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

const { Player } = await import('../ui/player/player.js');
const { ResumeSync } = await import('../ui/player/resume.js');
const { startFakeNavidrome } = await import('./fake-navidrome.js');
const { browser, startCoax } = await import('./helpers.js');

const song = (id) => ({ id, title: id, duration: 100, suffix: 'flac', contentType: 'audio/flac' });
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeTimers() {
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => { pending.set(next, { fn, ms }); return next++; },
    clearTimeout: (id) => pending.delete(id),
    /** Runs every timer that is due within `ms`. */
    async run(ms) {
      for (const [id, timer] of [...pending]) {
        if (timer.ms <= ms) {
          pending.delete(id);
          await timer.fn();
        }
      }
    },
    count: () => pending.size,
  };
}

let sent;
let serverQueue;
let timers;
let clock;

const api = {
  send: async (endpoint, params) => { sent.push({ endpoint, params }); },
  get: async (endpoint) => {
    if (serverQueue === 'down') throw new Error('offline');
    return serverQueue ? { [endpoint === 'getPlayQueueByIndex' ? 'playQueueByIndex' : 'playQueue']: serverQueue } : {};
  },
};

function make({ extensions = {}, active = () => true } = {}) {
  const player = new Player({
    accountKey: 'r', extensions, quality: () => ({ mode: 'original', bitRate: 320 }), autoplay: () => false, similar: async () => [],
  });
  const resume = new ResumeSync({ player, api, extensions, active, now: () => clock, timers });
  return { player, resume };
}

beforeEach(() => {
  sent = [];
  serverQueue = null;
  timers = fakeTimers();
  clock = 1_800_000_000_000;
});

describe('resume: saving', () => {
  test('a changed queue is saved shortly after, by index when the server can', async () => {
    const { player, resume } = make({ extensions: { indexBasedQueue: [1] } });
    await resume.start();
    player.playSongs([song('a'), song('b'), song('c')], { start: 1 });
    await flush();
    assert.equal(sent.length, 0, 'not at once');
    await timers.run(3000);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].endpoint, 'savePlayQueueByIndex');
    assert.deepEqual(sent[0].params, { id: ['a', 'b', 'c'], currentIndex: 1, position: 0 });
    resume.stop();
    player.destroy();
  });

  test('older servers get savePlayQueue with the current song', async () => {
    const { player, resume } = make();
    await resume.start();
    player.playSongs([song('a'), song('b')], { start: 1 });
    await timers.run(3000);
    assert.equal(sent[0].endpoint, 'savePlayQueue');
    assert.deepEqual(sent[0].params, { id: ['a', 'b'], current: 'b', position: 0 });
  });

  test('nothing is saved for an empty queue, or while another device is being controlled, or offline', async () => {
    let on = true;
    const { player, resume } = make({ active: () => on });
    await resume.start();
    await resume.save();
    assert.equal(sent.length, 0);
    player.playSongs([song('a')]);
    on = false;
    await resume.save();
    assert.equal(sent.length, 0);
    on = true;
    player.follow({ name: 'Other', command() {}, play() {}, playNext() {}, add() {} });
    await resume.save();
    assert.equal(sent.length, 0);
  });

  test('an unchanged queue is not saved again, but a playing one is every half minute', async () => {
    const { player, resume } = make();
    await resume.start();
    player.playSongs([song('a'), song('b')]);
    await flush();
    await resume.save();
    await resume.save();
    assert.equal(sent.length, 1);
    clock += 31_000;
    await resume.save();
    assert.equal(sent.length, 2);
  });

  test('a failed save is tried again next time', async () => {
    const { player, resume } = make();
    await resume.start();
    player.playSongs([song('a')]);
    const original = api.send;
    api.send = async () => { throw new Error('nope'); };
    await resume.save();
    api.send = original;
    await resume.save();
    assert.equal(sent.length, 1);
  });

  test('very long queues are cut to a window around the current song', async () => {
    const { player, resume } = make();
    await resume.start();
    player.playSongs(Array.from({ length: 3000 }, (_, i) => song(`s${i}`)), { start: 2000 });
    await resume.save();
    assert.equal(sent[0].params.id.length, 1000);
    assert.equal(sent[0].params.id[100], 's2000');
    assert.equal(sent[0].params.current, 's2000');
  });
});

describe('resume: picking up', () => {
  const saved = (extra = {}) => ({
    entry: [song('x'), song('y'), song('z')], currentIndex: 2, position: 47_000, changed: new Date(clock).toISOString(), ...extra,
  });

  test('a device with nothing of its own shows the saved queue, paused where it was', async () => {
    serverQueue = saved();
    const { player, resume } = make({ extensions: { indexBasedQueue: [1] } });
    assert.equal(await resume.start(), true);
    assert.deepEqual(player.queue.items.map((i) => i.song.id), ['x', 'y', 'z']);
    assert.equal(player.song.id, 'z');
    assert.equal(player.position, 47);
    assert.equal(player.playing, false);
    assert.equal(player.audio.src, '', 'nothing is fetched until Play');
  });

  test('older servers say which song by id', async () => {
    serverQueue = { ...saved(), currentIndex: undefined, current: 'y' };
    const { player, resume } = make();
    await resume.start();
    assert.equal(player.song.id, 'y');
  });

  test('a newer saved queue replaces this device’s older one, an older one does not', async () => {
    const { player, resume } = make();
    player.restoredAt = clock - 60_000;
    player.load([song('mine')], { play: false });
    serverQueue = saved({ changed: new Date(clock - 120_000).toISOString() });
    assert.equal(await resume.start(), false);
    assert.equal(player.song.id, 'mine');

    clock += 60_000;
    serverQueue = saved({ changed: new Date(clock).toISOString() });
    assert.equal(await resume.check(), true);
    assert.equal(player.song.id, 'z');
  });

  test('this device’s own saves do not look like someone else’s', async () => {
    const { player, resume } = make();
    await resume.start();
    player.playSongs([song('a'), song('b')]);
    await resume.save();
    player.pause();
    clock += 10_000;
    serverQueue = saved({ changed: new Date(clock - 8000).toISOString() });
    assert.equal(await resume.check(), false);
    assert.equal(player.song.id, 'a');
  });

  test('it leaves a playing device alone, and does not check more than twice a minute', async () => {
    const { player, resume } = make();
    await resume.start();
    player.playSongs([song('a')]);
    await flush();
    assert.equal(player.playing, true);
    serverQueue = saved();
    assert.equal(await resume.check(), false);
    player.pause();
    assert.equal(await resume.check(), false, 'too soon after the start');
    clock += 31_000;
    assert.equal(await resume.check(), true);
  });

  test('no saved queue, an error, or being offline changes nothing', async () => {
    const { player, resume } = make({ active: () => false });
    serverQueue = saved();
    assert.equal(await resume.start(), false);
    const second = make();
    serverQueue = 'down';
    assert.equal(await second.resume.start(), false);
    serverQueue = null;
    assert.equal(await make().resume.start(), false);
    assert.equal(player.queue.length, 0);
  });
});

describe('resume: through the backend', () => {
  test('the queue is saved and read back per account', async () => {
    const fake = await startFakeNavidrome();
    const coax = await startCoax({ NAVIDROME_URL: fake.url });
    try {
      const alice = browser(coax.port);
      const bob = browser(coax.port);
      assert.equal((await alice.login({ username: 'alice', password: 'wonderland' })).status, 200);
      assert.equal((await bob.login({ username: 'bob', password: 'builder' })).status, 200);

      const save = await alice.post('/api/rest/savePlayQueueByIndex', { id: ['song-1', 'song-2'], currentIndex: 1, position: 4000 });
      assert.equal(save.status, 200);
      const mine = await alice.request('/api/rest/getPlayQueueByIndex');
      assert.deepEqual(mine.json.playQueueByIndex.entry.map((s) => s.id), ['song-1', 'song-2']);
      assert.equal(mine.json.playQueueByIndex.currentIndex, 1);

      const theirs = await bob.request('/api/rest/getPlayQueueByIndex');
      assert.equal(theirs.status, 200);
      assert.equal(theirs.json.playQueueByIndex, undefined, 'Bob has no queue of his own');

      const old = await alice.post('/api/rest/savePlayQueue', { id: ['song-3'], current: 'song-3', position: 1 });
      assert.equal(old.status, 200);
      assert.equal((await alice.request('/api/rest/getPlayQueue')).json.playQueue.current, 'song-3');
    } finally {
      await coax.stop();
      await fake.close();
    }
  });
});
