// Crossplay: ties this device's player to the relay.
//
// A device is in one of three roles:
//   player      it makes the sound, and tells the others where it is
//   controller  another device plays; this one shows that and sends controls
//   idle        nothing is playing anywhere
//
// The player's own controls do not change. When another device is playing,
// `player.follow()` makes them send commands to it instead (see player.js).

import { Emitter } from '../lib/emitter.js';
import { LIMITS } from './protocol.js';

const SEND_DELAY = 120;
const POSITION_EVERY = 5000;
const DRIFT_MS = 1500;
const FETCH_AT_ONCE = 6;
const CACHE_LIMIT = 6000;

/** At most `limit` ids around `index`, and where `index` falls in them. */
export function windowOf(ids, index, limit = LIMITS.queue) {
  if (ids.length <= limit) return { ids, index };
  const start = Math.max(0, Math.min(index - 100, ids.length - limit));
  return { ids: ids.slice(start, start + limit), index: index - start };
}

export class Crossplay extends Emitter {
  devices = [];
  activeId = null;
  activeOnline = false;
  /** Last problem worth telling the person about. */
  lastError = '';

  #player;
  #client;
  #fetchSong;
  #self;
  #cache = new Map();
  #resolving = 0;
  #sent = null;
  #sentAt = 0;
  #timer = 0;
  #pending = new Map();
  #refs = 0;
  #offs = [];
  #following = false;
  #relayNow;

  /**
   * @param {object} options
   * @param {import('../player/player.js').Player} options.player
   * @param {import('./client.js').RelayClient} options.client
   * @param {(id: string) => Promise<object>} options.fetchSong
   * @param {() => number} [options.now]
   */
  constructor({ player, client, fetchSong, now = () => Date.now() }) {
    super();
    this.#player = player;
    this.#client = client;
    this.#fetchSong = fetchSong;
    this.#self = client.device().id;
    this.#relayNow = () => now() + client.clockOffset;
    this.now = now;
  }

  get self() {
    return this.#self;
  }

  get status() {
    return this.#client.status;
  }

  get client() {
    return this.#client;
  }

  /** The device being controlled from here, or null. */
  get controlling() {
    return this.#following ? this.devices.find((d) => d.id === this.activeId) ?? null : null;
  }

  get playingHere() {
    return this.activeId === this.#self;
  }

  start() {
    const on = (event, handler) => this.#offs.push(this.#client.on(event, handler.bind(this)));
    on('welcome', this.#welcome);
    on('devices', (m) => this.#setDevices(m.devices));
    on('active', (m) => this.#setActive(m.deviceId, m.online));
    on('state', this.#onState);
    on('position', this.#onPosition);
    on('command', this.#onCommand);
    on('release', this.#onRelease);
    on('yield', this.#onYield);
    on('take', this.#onTake);
    on('ack', (m) => this.#settle(m.ref, m.ok ? null : new Error(m.error || 'That did not work.')));
    on('error', (m) => {
      this.#settle(m.ref, new Error(m.message));
      this.#fail(m.message);
    });
    on('status', () => {
      if (!this.#client.online) this.#lostConnection();
      this.emit('change');
    });
    for (const event of ['queue', 'track', 'state', 'volume']) this.#offs.push(this.#player.on(event, () => this.#playerChanged()));
    // Songs this device already has never need looking up when another device asks for them.
    this.#offs.push(this.#player.on('queue', () => {
      if (!this.#following) this.remember(this.#player.queue.items.map((item) => item.song));
    }));
    this.remember(this.#player.queue.items.map((item) => item.song));
    this.#offs.push(this.#player.on('time', () => this.#playerMoved()));
    this.#client.start();
  }

  stop() {
    this.#client.stop();
    for (const off of this.#offs.splice(0)) off();
    clearTimeout(this.#timer);
    this.#unfollow();
  }

  /** Remembers songs this device already has, so other devices’ queues of them need no lookups. */
  remember(songs) {
    for (const song of songs) {
      this.#cache.delete(song.id);
      this.#cache.set(song.id, song);
    }
    while (this.#cache.size > CACHE_LIMIT) this.#cache.delete(this.#cache.keys().next().value);
  }

  rename(name) {
    this.#client.send({ t: 'device', name });
  }

  // --- Choosing where music plays ---

  /** Moves playback to `deviceId`, which may be this device. Resolves when the relay has done it. */
  async transferTo(deviceId) {
    if (!this.#client.online) throw new Error('Crossplay is not connected.');
    const target = this.devices.find((d) => d.id === deviceId);
    if (!target) throw new Error('That device is offline.');
    if (deviceId === this.activeId && this.activeOnline) return;

    const message = { t: 'transfer', to: deviceId };
    if (!this.activeOnline) {
      // Nothing is playing anywhere: start from what this device has queued.
      const state = this.#player.describe();
      if (!state.queue.length) {
        if (deviceId === this.#self) return;
        throw new Error('Pick something to play first.');
      }
      message.state = state;
      message.play = true;
    } else if (deviceId === this.#self) {
      message.play = true;
    }
    await this.#request(message);
  }

  // --- Telling the relay what this device is doing ---

  #playerChanged() {
    if (this.#following || !this.#client.online) return;
    // Starting to play here makes this the player.
    if (this.#player.playing && this.activeId !== this.#self) {
      this.#claim();
      return;
    }
    if (this.activeId !== this.#self) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#report(), SEND_DELAY);
  }

  #playerMoved() {
    if (this.#following || this.activeId !== this.#self || !this.#sent || !this.#client.online) return;
    const now = this.now();
    const expected = this.#sent.positionMs + (this.#sent.playing ? now - this.#sentAt : 0);
    const actual = Math.round(this.#player.position * 1000);
    if (Math.abs(actual - expected) > DRIFT_MS || now - this.#sentAt >= POSITION_EVERY) {
      this.#sent = { ...this.#sent, positionMs: actual, playing: this.#player.playing };
      this.#sentAt = now;
      this.#client.send({ t: 'position', positionMs: actual, playing: this.#player.playing });
    }
  }

  #report() {
    if (this.activeId !== this.#self || this.#following) return;
    const state = this.#player.describe(LIMITS.queue);
    this.#sent = state;
    this.#sentAt = this.now();
    this.#client.send({ t: 'state', state });
  }

  #claim() {
    const state = this.#player.describe(LIMITS.queue);
    this.#sent = state;
    this.#sentAt = this.now();
    this.activeId = this.#self;
    this.activeOnline = true;
    this.#client.send({ t: 'claim', state });
    this.emit('change');
  }

  // --- Hearing from the relay ---

  #welcome(message) {
    this.#sent = null;
    this.#setDevices(message.devices);
    const { active } = message;
    if (!active) {
      this.#setActive(null, false);
      if (this.#player.playing) this.#claim();
      return;
    }
    this.#setActive(active.deviceId, active.online, active);
    if (active.deviceId === this.#self) {
      // Back after a drop, or the page was reloaded: tell the others where this is.
      this.#report();
    }
  }

  #setDevices(devices) {
    this.devices = devices;
    this.emit('change');
  }

  #setActive(id, online, report = null) {
    this.activeId = id;
    this.activeOnline = Boolean(online);
    if (id === null) {
      this.#unfollow();
    } else if (id === this.#self) {
      this.#unfollow();
    } else {
      this.#follow(id, report);
    }
    this.emit('change');
  }

  #follow(id, report = null) {
    const device = this.devices.find((d) => d.id === id);
    this.#following = true;
    this.#player.follow({
      name: device?.name ?? 'another device',
      command: (cmd, args) => this.#command(cmd, args),
      play: (songs, options) => this.#playOn(songs, options),
      playNext: (songs) => this.#addOn('queue.next', songs),
      add: (songs) => this.#addOn('queue.add', songs),
    });
    if (report?.state) this.#apply(report.state, report.at);
    else if (!this.activeOnline) this.#player.show({ ...this.#shown(), playing: false, localAt: this.now() });
  }

  #unfollow() {
    if (!this.#following) return;
    this.#following = false;
    this.#resolving += 1;
    this.#player.unfollow();
  }

  /** What the controlled player last reported, as the player shows it. */
  #shown() {
    const { queue } = this.#player;
    return {
      index: queue.index,
      positionMs: Math.round(this.#player.position * 1000),
      volume: this.#player.volume,
      muted: this.#player.muted,
      repeat: queue.repeat,
      shuffle: queue.shuffled,
    };
  }

  #onState(message) {
    if (!this.#following || message.from !== this.activeId) return;
    this.#apply(message.state, message.at);
  }

  #onPosition(message) {
    if (!this.#following || message.from !== this.activeId) return;
    const age = Math.max(0, this.#relayNow() - message.at);
    this.#player.show({
      ...this.#shown(),
      positionMs: message.positionMs,
      localAt: this.now() - age,
      playing: message.playing,
    });
  }

  /** Shows a state reported by the playing device. */
  async #apply(state, at) {
    const age = Math.max(0, this.#relayNow() - at);
    const shown = {
      index: state.index,
      positionMs: state.positionMs,
      localAt: this.now() - age,
      playing: this.activeOnline && state.playing,
      volume: state.volume,
      muted: state.muted,
      repeat: state.repeat,
      shuffle: state.shuffle,
    };
    const here = this.#player.queue.items.map((item) => item.song.id);
    if (here.length === state.queue.length && here.every((id, i) => id === state.queue[i])) {
      this.#player.show({ ...shown, songs: null });
      return;
    }
    const turn = ++this.#resolving;
    const found = await this.#songsFor(state.queue, state.index, turn);
    if (!found || turn !== this.#resolving || !this.#following) return;
    this.#player.show({ ...shown, songs: found.songs, index: found.index });
  }

  /**
   * Looks up the songs for a list of ids. Songs that cannot be found are left
   * out, and the index moves with them. Returns null if a newer request began.
   */
  async #songsFor(ids, index, turn) {
    const missing = ids.filter((id) => !this.#cache.has(id));
    const unique = [...new Set(missing)];
    let next = 0;
    const worker = async () => {
      while (next < unique.length) {
        if (turn !== undefined && turn !== this.#resolving) return;
        const id = unique[next];
        next += 1;
        try {
          const song = await this.#fetchSong(id);
          if (song) this.remember([song]);
        } catch {
          // Gone from the library: it is skipped below.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FETCH_AT_ONCE, unique.length) }, worker));
    if (turn !== undefined && turn !== this.#resolving) return null;

    const songs = [];
    let before = 0;
    ids.forEach((id, i) => {
      const song = this.#cache.get(id);
      if (!song) return;
      if (i < index) before += 1;
      songs.push(song);
    });
    return { songs, index: songs.length ? Math.min(before, songs.length - 1) : -1 };
  }

  // --- Controlling another device ---

  #command(cmd, args = {}) {
    const ref = `c${(this.#refs += 1)}`;
    const sent = this.#client.send({ t: 'command', ref, to: this.activeId, cmd, args });
    if (!sent) this.#fail('Crossplay is not connected.');
  }

  #playOn(songs, { start = 0, shuffle } = {}) {
    this.remember(songs);
    const ids = songs.map((song) => song.id);
    let from = start;
    if (shuffle) from = Math.floor(Math.random() * ids.length);
    const { ids: window, index } = windowOf(ids, from);
    this.#command('queue.set', { ids: window, index, positionMs: 0, play: true });
    if (shuffle !== undefined) this.#command('shuffle', { on: Boolean(shuffle) });
  }

  #addOn(cmd, songs) {
    this.remember(songs);
    this.#command(cmd, { ids: songs.map((song) => song.id).slice(0, LIMITS.queue) });
  }

  // --- Being controlled ---

  async #onCommand(message) {
    if (this.activeId !== this.#self) return;
    let error = null;
    try {
      await this.#run(message.cmd, message.args);
    } catch (failure) {
      error = failure.message || 'That did not work.';
    }
    if (message.ref) this.#client.send({ t: 'ack', to: message.from, ref: message.ref, ok: !error, error: error ?? undefined });
  }

  async #run(cmd, args) {
    const player = this.#player;
    switch (cmd) {
      case 'play':
        if (!player.playing) player.toggle();
        break;
      case 'pause': player.pause(); break;
      case 'toggle': player.toggle(); break;
      case 'next': await player.next(); break;
      case 'previous': player.previous(); break;
      case 'seek': player.seek(args.positionMs / 1000); break;
      case 'volume': player.setVolume(args.value); break;
      case 'mute':
        if (player.muted !== args.muted) player.toggleMute();
        break;
      case 'shuffle':
        if (player.queue.shuffled !== args.on) player.toggleShuffle();
        break;
      case 'repeat':
        for (let i = 0; i < 3 && player.queue.repeat !== args.mode; i++) player.cycleRepeat();
        break;
      case 'jump': player.jump(args.index); break;
      case 'queue.remove': player.remove(args.index); break;
      case 'queue.move': player.move(args.from, args.to); break;
      case 'queue.clear': player.clear(); break;
      case 'queue.set': {
        const found = await this.#songsFor(args.ids, args.index);
        if (!found.songs.length) throw new Error('None of those songs could be found.');
        player.load(found.songs, { index: found.index, positionMs: args.positionMs, play: args.play });
        break;
      }
      case 'queue.add':
      case 'queue.next': {
        const found = await this.#songsFor(args.ids, -1);
        if (cmd === 'queue.add') player.addToQueue(found.songs);
        else player.playNext(found.songs);
        break;
      }
      default:
        throw new Error('This device does not know that command.');
    }
  }

  #onRelease(message) {
    // Whoever is taking over needs to know where this got to, and whether it was playing.
    const state = this.#player.describe(LIMITS.queue);
    this.#player.pause();
    this.#client.send({ t: 'released', ref: message.ref, state });
  }

  #onYield() {
    this.#player.pause();
  }

  async #onTake(message) {
    const { state } = message;
    this.#unfollow();
    const turn = ++this.#resolving;
    const found = await this.#songsFor(state.queue, state.index);
    if (turn !== this.#resolving) return;
    if (!found.songs.length) {
      this.#fail('None of those songs could be found.');
      this.#report();
      return;
    }
    this.activeId = this.#self;
    this.activeOnline = true;
    this.#player.load(found.songs, {
      index: found.index, positionMs: state.positionMs, play: message.play, repeat: state.repeat,
    });
    this.#report();
    this.emit('change');
  }

  // --- Requests with an answer ---

  #request(message) {
    const ref = `t${(this.#refs += 1)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(ref);
        reject(new Error('The other device did not answer.'));
      }, 10_000);
      this.#pending.set(ref, (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      });
      if (!this.#client.send({ ...message, ref })) {
        clearTimeout(timer);
        this.#pending.delete(ref);
        reject(new Error('Crossplay is not connected.'));
      }
    });
  }

  #settle(ref, error) {
    const done = this.#pending.get(ref);
    if (!done) return;
    this.#pending.delete(ref);
    done(error);
  }

  #fail(message) {
    this.lastError = message;
    this.emit('error', message);
  }

  /** Without the relay, nothing is controlled and nobody else is listed. */
  #lostConnection() {
    this.devices = [];
    for (const done of this.#pending.values()) done(new Error('Crossplay is not connected.'));
    this.#pending.clear();
    // A device that was only controlling goes back to being on its own.
    if (this.#following) {
      this.activeId = null;
      this.activeOnline = false;
      this.#unfollow();
    }
  }
}
