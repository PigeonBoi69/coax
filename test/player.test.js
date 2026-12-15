// The player with pretend audio elements: how it hands over between tracks.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

const made = [];

class FakeAudio extends EventTarget {
  #src = null;
  paused = true;
  currentTime = 0;
  duration = Number.NaN;
  ended = false;
  error = null;
  volume = 1;
  muted = false;
  plays = 0;

  constructor() {
    super();
    made.push(this);
  }

  set src(value) { this.#src = value; }
  get src() { return this.#src ?? ''; }
  getAttribute(name) { return name === 'src' ? this.#src : null; }
  removeAttribute(name) { if (name === 'src') this.#src = null; }
  canPlayType() { return 'maybe'; }
  load() {}

  play() {
    this.paused = false;
    this.plays += 1;
    queueMicrotask(() => this.dispatchEvent(new Event('playing')));
    return Promise.resolve();
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }

  /** Where the song is, as the element would report it. */
  at(seconds, duration = 100) {
    this.duration = duration;
    this.currentTime = seconds;
    this.dispatchEvent(new Event('timeupdate'));
  }
}

const gainParam = () => ({ calls: [], setValueAtTime(...a) { this.calls.push(['set', ...a]); }, cancelScheduledValues() {}, setTargetAtTime() {}, setValueCurveAtTime(...a) { this.calls.push(['curve', ...a]); }, value: 1 });
const contexts = [];

class FakeContext {
  currentTime = 0;
  state = 'running';
  destination = { connect() {} };
  gains = [];
  constructor() { contexts.push(this); }
  #node() { return { connect: (to) => to, gain: gainParam(), frequency: {}, Q: {} }; }
  createGain() { const node = this.#node(); this.gains.push(node); return node; }
  createBiquadFilter() { return this.#node(); }
  createMediaElementSource() { return this.#node(); }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const song = (id, extra = {}) => ({ id, title: id, duration: 100, suffix: 'flac', contentType: 'audio/flac', bitRate: 900, ...extra });
const idOf = (element) => /\/(?:stream|transcode\/stream)\/([^?]+)/.exec(element.src)?.[1];

globalThis.Audio = FakeAudio;
globalThis.AudioContext = FakeContext;
globalThis.addEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
const { Player } = await import('../ui/player/player.js');
const { DEFAULTS } = await import('../ui/settings/schema.js');

function start({ audio = {}, quality = { mode: 'original', bitRate: 320 } } = {}) {
  const settings = { ...DEFAULTS, ...audio };
  const player = new Player({
    accountKey: 't', extensions: {}, quality: () => quality, autoplay: () => false, audio: () => settings, similar: async () => [],
  });
  player.playSongs([song('a'), song('b'), song('c')]);
  return { player };
}

beforeEach(() => {
  made.length = 0;
  contexts.length = 0;
  mock.timers.enable({ apis: ['setTimeout'] });
});
afterEach(() => mock.timers.reset());

describe('gapless playback', () => {
  test('gets the next track ready while this one plays', async () => {
    const { player } = start();
    const [first, second] = made;
    await flush();
    assert.equal(idOf(first), 'a');
    assert.equal(first.plays, 1);
    assert.equal(idOf(second), 'b');
    assert.equal(second.paused, true, 'it is loaded, not playing');
    player.destroy();
  });

  test('hands over just before the end, with no pause between', async () => {
    const { player } = start();
    const [first, second] = made;
    await flush();
    first.at(99.9);
    mock.timers.tick(100);
    await flush();
    assert.equal(player.song.id, 'b');
    assert.equal(player.audio, second);
    assert.equal(second.plays, 1);
    // Track c is being readied on the element that just finished.
    mock.timers.tick(1000);
    await flush();
    assert.equal(idOf(first), 'c');
    player.destroy();
  });

  test('does not hand over early when the length is only an estimate', async () => {
    const { player } = start({ quality: { mode: 'opus', bitRate: 128 } });
    const [first, second] = made;
    await flush();
    await flush();
    assert.equal(idOf(second), 'b');
    first.at(99.9);
    mock.timers.tick(500);
    assert.equal(player.song.id, 'a');
    // It goes the moment the track ends.
    first.dispatchEvent(new Event('ended'));
    assert.equal(player.song.id, 'b');
    assert.equal(player.audio, second);
    player.destroy();
  });

  test('pressing Next while playing switches to the track that is waiting', async () => {
    const { player } = start();
    const [first, second] = made;
    await flush();
    await player.next();
    assert.equal(player.song.id, 'b');
    assert.equal(player.audio, second);
    assert.equal(idOf(first), 'a', 'the old one is left to finish, then cleared');
    mock.timers.tick(700);
    assert.equal(idOf(first), 'c', 'and then readies the track after');
    assert.equal(first.paused, true);
    player.destroy();
  });

  test('“stop after this track” lets it finish, moves on to the next one and stays quiet', async () => {
    const { player } = start();
    const [first] = made;
    await flush();
    player.stopAfter = true;
    let slept = 0;
    player.on('sleep', () => { slept += 1; });
    first.dispatchEvent(new Event('ended'));
    await flush();
    assert.equal(slept, 1);
    assert.equal(player.stopAfter, false, 'one use only');
    assert.equal(player.song.id, 'b', 'the next track is ready to be played');
    assert.ok(made.every((audio) => audio.paused), 'nothing is playing');
    player.destroy();
  });

  test('“stop after this track” is not used up by pressing Next', async () => {
    const { player } = start();
    await flush();
    player.stopAfter = true;
    await player.next();
    assert.equal(player.stopAfter, true);
    assert.equal(player.song.id, 'b');
    player.destroy();
  });

  test('a change to the queue means a different track is readied', async () => {
    const { player } = start();
    const [, second] = made;
    await flush();
    player.playNext([song('x')]);
    await flush();
    assert.equal(idOf(second), 'x');
    player.destroy();
  });

  test('with gapless off, nothing is readied and the same element carries on', async () => {
    const { player } = start({ audio: { gapless: false } });
    const [first, second] = made;
    await flush();
    assert.equal(second.getAttribute('src'), null);
    first.dispatchEvent(new Event('ended'));
    assert.equal(player.audio, first);
    assert.equal(idOf(first), 'b');
    player.destroy();
  });

  test('a waiting track that failed to load is not used', async () => {
    const { player } = start();
    const [first, second] = made;
    await flush();
    second.error = { code: 4 };
    first.dispatchEvent(new Event('ended'));
    assert.equal(player.audio, first);
    assert.equal(idOf(first), 'b');
    player.destroy();
  });

  test('repeating one track readies the same track again', async () => {
    const { player } = start();
    player.cycleRepeat();
    player.cycleRepeat();
    assert.equal(player.queue.repeat, 'one');
    const [first, second] = made;
    await flush();
    assert.equal(idOf(second), 'a');
    first.at(99.95);
    mock.timers.tick(100);
    assert.equal(player.audio, second);
    assert.equal(player.song.id, 'a');
    player.destroy();
  });
});

describe('crossfade', () => {
  test('starts the next track early and fades the old one out', async () => {
    const { player } = start({ audio: { crossfade: 4 } });
    const [first, second] = made;
    assert.equal(contexts.length, 1, 'Web Audio is built because crossfade needs it');
    await flush();
    first.at(96, 100);
    mock.timers.tick(100);
    await flush();
    assert.equal(player.audio, second);
    assert.equal(second.plays, 1);
    assert.equal(first.paused, false, 'the old track is still sounding while it fades');
    const curves = contexts[0].gains.flatMap((node) => node.gain.calls.filter(([kind]) => kind === 'curve'));
    assert.equal(curves.length, 2);
    assert.ok(curves.every(([, , , length]) => length === 4));
    mock.timers.tick(4500);
    assert.equal(first.paused, true);
    assert.equal(idOf(first), 'c');
    player.destroy();
  });

  test('pausing in the middle of a fade stops the old track at once', async () => {
    const { player } = start({ audio: { crossfade: 6 } });
    const [first] = made;
    await flush();
    first.at(94, 100);
    mock.timers.tick(100);
    await flush();
    player.pause();
    assert.equal(first.getAttribute('src'), null, 'the old track is cleared and not given a new one while paused');
    assert.equal(player.audio.paused, true);
    player.destroy();
  });

  test('without Web Audio it still plays, with no fade', async () => {
    globalThis.AudioContext = class { constructor() { throw new Error('no'); } };
    const { player } = start({ audio: { crossfade: 4 } });
    const [first, second] = made;
    await flush();
    first.at(99.95);
    mock.timers.tick(100);
    assert.equal(player.audio, second);
    player.destroy();
    globalThis.AudioContext = FakeContext;
  });
});

describe('volume', () => {
  test('is set on the elements, or on the master gain once Web Audio is in use', async () => {
    const plain = start().player;
    plain.setVolume(0.4);
    assert.deepEqual(made.slice(0, 2).map((e) => e.volume), [0.4, 0.4]);
    plain.toggleMute();
    assert.deepEqual(made.slice(0, 2).map((e) => e.muted), [true, true]);
    plain.destroy();

    made.length = 0;
    const graph = start({ audio: { replayGain: 'track' } }).player;
    graph.setVolume(0.4);
    assert.deepEqual(made.slice(0, 2).map((e) => e.volume), [1, 1], 'the elements stay at full');
    graph.destroy();
  });

  test('ReplayGain sets each track’s own level', async () => {
    const player = new Player({
      accountKey: 't', extensions: {}, quality: () => ({ mode: 'original', bitRate: 320 }), autoplay: () => false,
      audio: () => ({ ...DEFAULTS, replayGain: 'track' }), similar: async () => [],
    });
    player.playSongs([song('a', { replayGain: { trackGain: -6 } }), song('b')]);
    await flush();
    const levels = contexts[0].gains.flatMap((node) => node.gain.calls.filter(([kind]) => kind === 'set').map(([, value]) => value));
    assert.ok(levels.some((value) => Math.abs(value - 10 ** (-6 / 20)) < 1e-9));
    player.destroy();
  });
});
