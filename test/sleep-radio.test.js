import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { Emitter } from '../ui/lib/emitter.js';
import { SleepTimer, sleepLabel } from '../ui/player/sleep-timer.js';
import { buildRadio } from '../ui/player/radio.js';

class FakePlayer extends Emitter {
  volume = 0.8;
  paused = 0;
  stopAfter = false;
  setVolume(value) { this.volume = value; }
  pause() { this.paused += 1; }
}

let clock;
let intervals;
const timers = {
  setInterval: (fn) => { intervals.push(fn); return intervals.length; },
  clearInterval: (id) => { intervals[id - 1] = null; },
};
const advance = (ms) => {
  for (let spent = 0; spent < ms; spent += 500) {
    clock += 500;
    for (const fn of intervals) fn?.();
  }
};

beforeEach(() => {
  clock = 1_000_000;
  intervals = [];
});

describe('sleep timer', () => {
  test('pauses at the end, fading the last ten seconds, and puts the volume back', () => {
    const player = new FakePlayer();
    const timer = new SleepTimer({ player, now: () => clock, timers });
    timer.startMinutes(15);
    assert.deepEqual(timer.active, { kind: 'time', endsAt: clock + 900_000 });
    assert.equal(sleepLabel(timer), 'Sleep in 15 min');
    advance(14 * 60_000);
    assert.equal(player.volume, 0.8, 'not fading yet');
    advance(55_000);
    assert.ok(player.volume < 0.5 && player.volume > 0.3, `half way: ${player.volume}`);
    advance(5000);
    assert.equal(player.paused, 1);
    assert.equal(player.volume, 0.8);
    assert.equal(timer.active, null);
  });

  test('cancelling mid-fade restores the volume and does not pause', () => {
    const player = new FakePlayer();
    const timer = new SleepTimer({ player, now: () => clock, timers });
    timer.startMinutes(15);
    advance(15 * 60_000 - 3000);
    assert.ok(player.volume < 0.3);
    timer.cancel();
    assert.equal(player.volume, 0.8);
    advance(60_000);
    assert.equal(player.paused, 0);
  });

  test('starting again replaces the old timer', () => {
    const player = new FakePlayer();
    const timer = new SleepTimer({ player, now: () => clock, timers });
    timer.startMinutes(15);
    timer.startMinutes(30);
    advance(16 * 60_000);
    assert.equal(player.paused, 0);
    assert.equal(timer.active.kind, 'time');
  });

  test('stop after this track sets the flag the player honours, and can be cancelled', () => {
    const player = new FakePlayer();
    const timer = new SleepTimer({ player, now: () => clock, timers });
    let changes = 0;
    timer.on('change', () => changes++);
    timer.stopAfterTrack();
    assert.equal(player.stopAfter, true);
    assert.equal(sleepLabel(timer), 'Stops after this track');
    timer.cancel();
    assert.equal(player.stopAfter, false);
    assert.equal(sleepLabel(timer), '');
    assert.ok(changes >= 2);
  });
});

describe('instant mix', () => {
  const song = (id, extra = {}) => ({ id, title: id, artist: `artist-${id}`, genre: 'Folk', ...extra });

  test('starts with the chosen song, then similar ones, none twice', async () => {
    const pool = Array.from({ length: 40 }, (_, i) => song(`s${i}`));
    const library = {
      similarSongs: async () => pool.slice(0, 5),
      randomSongs: async () => pool,
    };
    const mix = await buildRadio(library, song('seed'));
    assert.equal(mix[0].id, 'seed');
    assert.ok(mix.length > 20, `got ${mix.length}`);
    assert.equal(new Set(mix.map((s) => s.id)).size, mix.length);
    assert.ok(mix.every((s) => !s.autoplayed), 'these were chosen, not suggested');
  });

  test('a library with nothing else still gives the song itself', async () => {
    const library = { similarSongs: async () => { throw new Error('no'); }, randomSongs: async () => [] };
    const mix = await buildRadio(library, song('only'));
    assert.deepEqual(mix.map((s) => s.id), ['only']);
  });
});
