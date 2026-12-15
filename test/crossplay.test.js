// Two players, a real relay between them: following, controlling, transferring.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { WebSocket } from 'ws';

const made = [];

class FakeAudio extends EventTarget {
  #src = null;
  paused = true;
  currentTime = 0;
  duration = Number.NaN;
  ended = false;
  volume = 1;
  muted = false;
  constructor() { super(); made.push(this); }
  set src(value) { this.#src = value; }
  get src() { return this.#src ?? ''; }
  getAttribute(name) { return name === 'src' ? this.#src : null; }
  removeAttribute(name) { if (name === 'src') this.#src = null; }
  canPlayType() { return 'maybe'; }
  load() {}
  play() {
    this.paused = false;
    queueMicrotask(() => this.dispatchEvent(new Event('playing')));
    return Promise.resolve();
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}

globalThis.Audio = FakeAudio;
globalThis.addEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

const { Player } = await import('../ui/player/player.js');
const { RelayClient } = await import('../ui/relay/client.js');
const { Crossplay } = await import('../ui/relay/crossplay.js');
const { startFakeNavidrome } = await import('./fake-navidrome.js');
const { startRelay, wait } = await import('./relay-helpers.js');

const SONGS = Object.fromEntries(
  ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, { id, title: `Song ${id}`, duration: 200, suffix: 'flac', contentType: 'audio/flac', bitRate: 900 }]),
);
const songs = (...ids) => ids.map((id) => ({ ...SONGS[id] }));

const until = async (check, what = 'condition', ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await wait(15);
  }
  assert.fail(`timed out waiting for ${what}`);
};

let fake;
let host;
let cookie;
const apps = [];

/** One running copy of Coax: a player, its connection and crossplay. */
function app(id, { name = id, key = 'alice' } = {}) {
  const player = new Player({
    accountKey: id, extensions: {}, quality: () => ({ mode: 'original', bitRate: 320 }), autoplay: () => false, similar: async () => [],
  });
  const audio = () => made.find((element) => element === player.audio);
  const client = new RelayClient({
    device: () => ({ id, name, type: 'web', canPlay: true }),
    url: `ws://127.0.0.1:${host.port}/relay`,
    open: (url) => new WebSocket(url, { headers: { cookie: key === 'alice' ? cookie : host.signIn(fake.url, key).cookie } }),
  });
  const lookups = [];
  const crossplay = new Crossplay({
    player, client, fetchSong: async (songId) => { lookups.push(songId); return SONGS[songId] ? { ...SONGS[songId] } : null; },
  });
  const self = {
    id, player, client, crossplay, lookups, audio,
    errors: [],
    async join() {
      crossplay.on('error', (message) => self.errors.push(message));
      crossplay.start();
      await until(() => client.online, `${id} to join`);
      return self;
    },
    stop() {
      crossplay.stop();
      player.destroy();
    },
  };
  apps.push(self);
  return self;
}

beforeEach(async () => {
  made.length = 0;
  fake = await startFakeNavidrome();
  host = await startRelay({ graceMs: 400, helloMs: 2000 });
  cookie = host.signIn(fake.url, 'alice').cookie;
});

afterEach(async () => {
  for (const one of apps.splice(0)) one.stop();
  await host.stop();
  await fake.close();
});

describe('crossplay: seeing and following', () => {
  test('each device lists the others', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    await until(() => laptop.crossplay.devices.length === 2, 'laptop to see the phone');
    assert.deepEqual(phone.crossplay.devices.map((d) => d.name).sort(), ['Laptop', 'Phone']);
    assert.equal(phone.crossplay.self, 'phone');
  });

  test('playing on one device shows up on the others, live', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    laptop.player.playSongs(songs('a', 'b', 'c'), { start: 1 });
    await until(() => phone.player.remote && phone.player.song?.id === 'b', 'the phone to show song b');
    assert.equal(phone.player.remote.name, 'Laptop');
    assert.equal(phone.player.playing, true);
    assert.deepEqual(phone.player.queue.items.map((i) => i.song.id), ['a', 'b', 'c']);
    assert.equal(phone.audio().paused, true, 'the phone makes no sound');
    assert.equal(phone.crossplay.controlling.id, 'laptop');
    assert.equal(laptop.crossplay.playingHere, true);

    laptop.player.pause();
    await until(() => phone.player.playing === false, 'pause to show');
    laptop.player.next();
    await until(() => phone.player.song?.id === 'c', 'the next song to show');
  });

  test('a device that joins later finds what is playing, and where', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    laptop.player.playSongs(songs('a', 'b', 'c'));
    await wait(50);
    laptop.audio().currentTime = 61;
    laptop.audio().dispatchEvent(new Event('timeupdate'));
    laptop.player.pause();
    await wait(300);
    const phone = await app('phone').join();
    await until(() => phone.player.song?.id === 'a' && phone.player.remote, 'the phone to follow');
    assert.ok(Math.abs(phone.player.position - 61) < 2, `position ${phone.player.position}`);
    assert.equal(phone.player.playing, false);
  });

  test('songs already known are not looked up again', async () => {
    const laptop = await app('laptop').join();
    const phone = await app('phone').join();
    phone.player.load(songs('a', 'b'), { play: false });
    laptop.player.playSongs(songs('a', 'b'));
    await until(() => phone.player.remote && phone.player.song?.id === 'a', 'the phone to follow');
    assert.deepEqual(phone.lookups, []);
  });
});

describe('crossplay: controlling', () => {
  let laptop;
  let phone;

  beforeEach(async () => {
    laptop = await app('laptop', { name: 'Laptop' }).join();
    phone = await app('phone', { name: 'Phone' }).join();
    laptop.player.playSongs(songs('a', 'b', 'c'));
    await until(() => phone.player.remote && phone.player.song?.id === 'a', 'follow');
  });

  test('play, pause, next and previous', async () => {
    phone.player.pause();
    await until(() => !laptop.player.playing, 'the laptop to pause');
    phone.player.toggle();
    await until(() => laptop.player.playing, 'the laptop to play');
    phone.player.next();
    await until(() => laptop.player.song.id === 'b', 'the laptop to skip');
    await until(() => phone.player.song.id === 'b', 'the phone to show it');
    phone.player.jump(2);
    await until(() => laptop.player.song.id === 'c', 'jump');
  });

  test('seeking and volume', async () => {
    phone.player.seek(90);
    await until(() => Math.abs(laptop.player.position - 90) < 1, 'the laptop to seek');
    assert.ok(Math.abs(phone.player.position - 90) < 2);
    phone.player.setVolume(0.25);
    await until(() => laptop.player.volume === 0.25, 'volume');
    assert.equal(phone.player.volume, 0.25);
    phone.player.toggleMute();
    await until(() => laptop.player.muted, 'mute');
    await until(() => phone.player.muted, 'mute shown');
  });

  test('shuffle and repeat', async () => {
    phone.player.cycleRepeat();
    await until(() => laptop.player.queue.repeat === 'all', 'repeat on the laptop');
    await until(() => phone.player.queue.repeat === 'all', 'repeat on the phone');
    phone.player.toggleShuffle();
    await until(() => laptop.player.queue.shuffled, 'shuffle');
    await until(() => phone.player.queue.shuffled, 'shuffle shown');
  });

  test('editing the queue of the other device', async () => {
    phone.player.addToQueue(songs('d'));
    await until(() => laptop.player.queue.length === 4, 'add');
    phone.player.playNext(songs('e'));
    await until(() => laptop.player.queue.items[1].song.id === 'e', 'play next');
    phone.player.move(4, 2);
    await until(() => laptop.player.queue.items[2].song.id === 'd', 'move');
    phone.player.remove(1);
    await until(() => laptop.player.queue.items.every((i) => i.song.id !== 'e'), 'remove');
    await until(() => phone.player.queue.length === laptop.player.queue.length, 'phone follows the queue');
    assert.deepEqual(phone.player.queue.items.map((i) => i.song.id), laptop.player.queue.items.map((i) => i.song.id));
    phone.player.clear();
    await until(() => laptop.player.queue.length === 0, 'clear');
  });

  test('choosing music on the phone plays it on the laptop', async () => {
    phone.lookups.length = 0;
    phone.player.playSongs(songs('d', 'e', 'f'), { start: 2 });
    await until(() => laptop.player.song?.id === 'f', 'the laptop to play f');
    assert.equal(laptop.player.playing, true);
    assert.deepEqual(laptop.player.queue.items.map((i) => i.song.id), ['d', 'e', 'f']);
    await until(() => phone.player.song?.id === 'f', 'the phone to show it');
    assert.equal(phone.audio().paused, true);
    // The phone had the songs already, so the laptop needed no lookups for what it was sent.
    assert.deepEqual(phone.lookups, []);
    assert.deepEqual([...laptop.lookups].sort(), ['d', 'e', 'f']);
  });
});

describe('crossplay: transfer', () => {
  test('moves playback at the same position and stops the old device', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    laptop.player.playSongs(songs('a', 'b', 'c'), { start: 1 });
    laptop.audio().currentTime = 42;
    laptop.audio().dispatchEvent(new Event('timeupdate'));
    await until(() => phone.player.remote && phone.player.song?.id === 'b', 'follow');

    await phone.crossplay.transferTo('phone');
    await until(() => phone.player.playing && !phone.player.remote, 'the phone to start');
    assert.equal(phone.player.song.id, 'b');
    assert.ok(Math.abs(phone.player.position - 42) < 2, `the phone is at ${phone.player.position}`);
    assert.deepEqual(phone.player.queue.items.map((i) => i.song.id), ['a', 'b', 'c']);
    await until(() => !laptop.player.playing && laptop.player.remote, 'the laptop to stop and follow');
    assert.equal(laptop.audio().paused, true);
    assert.equal(laptop.player.remote.name, 'Phone');
    await until(() => laptop.player.playing, 'the laptop to show the phone playing');
    assert.equal(phone.crossplay.playingHere, true);
    assert.equal(laptop.crossplay.controlling.id, 'phone');
  });

  test('handing over from the playing device itself', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    laptop.player.playSongs(songs('a', 'b'));
    await until(() => phone.player.remote, 'follow');
    await laptop.crossplay.transferTo('phone');
    await until(() => phone.player.playing && phone.player.song?.id === 'a' && !phone.player.remote, 'phone playing');
    await until(() => laptop.player.remote?.name === 'Phone', 'laptop following');
    // And back again.
    await laptop.crossplay.transferTo('laptop');
    await until(() => laptop.player.playing && !laptop.player.remote, 'laptop playing again');
    await until(() => phone.player.remote?.name === 'Laptop' && !phone.player.audio.src, 'phone silent');
  });

  test('a queue built on a quiet device can be sent to another', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    phone.player.load(songs('d', 'e'), { index: 1, play: false });
    await wait(200);
    assert.equal(phone.player.playing, false);
    await phone.crossplay.transferTo('laptop');
    await until(() => laptop.player.song?.id === 'e' && laptop.player.playing, 'the laptop to play e');
    await until(() => phone.player.remote?.name === 'Laptop', 'the phone to follow');
  });

  test('nothing to send, or nowhere to send it, is explained', async () => {
    const laptop = await app('laptop').join();
    await app('phone').join();
    await until(() => laptop.crossplay.devices.length === 2, 'devices');
    await assert.rejects(laptop.crossplay.transferTo('phone'), /Pick something/);
    await assert.rejects(laptop.crossplay.transferTo('nobody'), /offline/);
  });

  test('a command for a device no longer playing does not land on the new one', async () => {
    const laptop = await app('laptop').join();
    const phone = await app('phone').join();
    laptop.player.playSongs(songs('a', 'b', 'c'));
    await until(() => phone.player.remote, 'follow');
    await phone.crossplay.transferTo('phone');
    await until(() => !phone.player.remote && phone.player.playing, 'phone playing');
    const before = phone.player.song.id;
    // The laptop still believed it was in charge for a moment: its next-track is a command to the phone, which is fine,
    // but a command it addressed to itself must be refused.
    laptop.client.send({ t: 'command', cmd: 'next', to: 'laptop' });
    await until(() => laptop.errors.includes('That device is no longer the one playing.'), 'refusal');
    assert.equal(phone.player.song.id, before);
  });
});

describe('crossplay: connection trouble', () => {
  test('the player keeps playing if the relay goes away, and is picked up again after', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    laptop.player.playSongs(songs('a', 'b', 'c'));
    await until(() => phone.player.remote, 'follow');

    // Cut the laptop's connection; it carries on playing by itself.
    for (const socket of [...host.relay.rooms.values()][0].conns.values()) {
      if (socket.device.id === 'laptop') socket.ws.terminate();
    }
    await until(() => laptop.client.status !== 'online', 'the laptop to notice');
    assert.equal(laptop.player.playing, true);
    laptop.player.next();
    assert.equal(laptop.player.song.id, 'b');
    await until(() => phone.player.playing === false, 'the phone to show it paused while the laptop is away');

    await until(() => laptop.client.online, 'the laptop to reconnect', 6000);
    await until(() => phone.player.song?.id === 'b' && phone.player.playing, 'the phone to follow again');
    assert.equal(laptop.crossplay.playingHere, true);
  });

  test('a device that was playing while away yields if another took over meanwhile', async () => {
    const laptop = await app('laptop', { name: 'Laptop' }).join();
    const phone = await app('phone', { name: 'Phone' }).join();
    laptop.player.playSongs(songs('a', 'b'));
    await until(() => phone.player.remote && phone.player.song?.id === 'a', 'follow');
    laptop.client.stop();
    await until(() => phone.crossplay.activeOnline === false, 'the laptop to be seen gone');
    assert.equal(phone.player.playing, false);

    // With the laptop gone, the phone carries on with that queue itself.
    await phone.crossplay.transferTo('phone');
    await until(() => phone.player.playing && !phone.player.remote, 'the phone to play');
    assert.deepEqual(phone.player.queue.items.map((i) => i.song.id), ['a', 'b']);

    // The laptop was still playing to itself while it was cut off.
    laptop.client.start();
    await until(() => laptop.client.online, 'laptop back');
    await until(() => laptop.player.remote?.name === 'Phone', 'the laptop to defer');
    assert.equal(laptop.audio().paused, true);
    assert.equal(phone.player.playing, true);
  });

  test('without the relay, everything still plays', async () => {
    await host.stop();
    host = await startRelay();
    const laptop = app('laptop');
    laptop.crossplay.start();
    laptop.player.playSongs(songs('a', 'b'));
    await wait(50);
    assert.equal(laptop.player.playing, true);
    laptop.player.next();
    assert.equal(laptop.player.song.id, 'b');
    await assert.rejects(laptop.crossplay.transferTo('x'), /not connected/);
  });
});

describe('crossplay: accounts', () => {
  test('another account’s devices are never listed or controlled', async () => {
    const mine = await app('laptop', { name: 'Mine' }).join();
    const theirs = await app('laptop', { name: 'Theirs', key: 'bob' }).join();
    mine.player.playSongs(songs('a', 'b'));
    await wait(300);
    assert.equal(theirs.player.remote, null);
    assert.deepEqual(theirs.crossplay.devices.map((d) => d.name), ['Theirs']);
    assert.equal(theirs.player.song, null);
    theirs.player.playSongs(songs('d'));
    await wait(300);
    assert.equal(mine.player.song.id, 'a');
  });
});
