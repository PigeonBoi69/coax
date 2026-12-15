// Connects the queue to two audio elements. One plays; the other gets the next
// track ready, so it can take over with no gap, or fade in over the end.

import { api } from '../data/client.js';
import { Emitter } from '../lib/emitter.js';
import { DEFAULTS } from '../settings/schema.js';
import { AudioGraph } from './audio-graph.js';
import { planTransition, replayGainFactor } from './audio-math.js';
import { conversionProfile, planPlayback } from './quality.js';
import { Queue, REPEAT_MODES } from './queue.js';
import { Scrobbler } from './scrobbler.js';

const RECENT_LIMIT = 200;

/** Songs picked by hand, even if autoplay suggested them the first time. */
const chosen = (songs) => songs.map(({ autoplayed, ...song }) => song);

export class Player extends Emitter {
  queue = new Queue();
  audio = new Audio();
  playing = false;
  loading = false;
  /** The last thing that was on, kept after the queue is emptied. */
  lastSong = null;
  /** When the queue kept in this browser was last saved (0 if there was none). */
  restoredAt = 0;
  /** Set by the sleep timer: stop when the current track ends. */
  stopAfter = false;

  #spare = new Audio(); // the one not playing: the next track, or the one fading out
  #graph = null;        // Web Audio, built only when a feature needs it
  #graphFailed = false;
  #volume = 1;
  #muted = false;
  #next = null;         // {key, song, element, source, offset}: ready on the spare
  #nextTurn = 0;        // so a slow reply for a track no longer next is ignored
  #preparing = null;
  #fade = null;         // {outgoing, timer} while the last track is leaving
  #transitionTimer = 0;
  #source = null;       // how the current track is being fetched
  #offset = 0;          // seconds skipped by the server on a converted stream
  #loadedKey = null;    // queue entry the audio element currently holds
  #resumeAt = 0;
  #sequence = 0;        // so a slow reply for an old track is ignored
  #failures = 0;
  #retries = 0;
  #savedAt = 0;
  #filling = null;
  #recent = [];
  #remote = null;       // another device that is the player: see follow()

  /**
   * @param {object} options
   * @param {string|number} options.accountKey
   * @param {object} options.extensions   what the server supports
   * @param {() => {mode: string, bitRate: number}} options.quality
   * @param {() => boolean} options.autoplay
   * @param {() => object} [options.audio]  gapless, crossfade, replayGain, replayGainPreamp, eq
   * @param {(seed: object, exclude: Set<string>) => Promise<object[]>} options.similar
   */
  constructor({ accountKey, extensions = {}, quality, autoplay, audio, similar }) {
    super();
    this.storageKey = `coax.player.${accountKey}`;
    this.canDecide = Object.hasOwn(extensions, 'transcoding');
    this.canOffset = Object.hasOwn(extensions, 'transcodeOffset');
    this.quality = quality;
    this.autoplay = autoplay;
    this.audioSettings = audio ?? (() => DEFAULTS);
    this.similar = similar;
    this.scrobbler = new Scrobbler({
      canReport: Object.hasOwn(extensions, 'playbackReport'),
      send: (endpoint, params, options) => {
        if (endpoint === 'scrobble' && params.submission) this.#played(params);
        return api.send(endpoint, params, options).catch(() => {});
      },
    });
    this.#listen(this.audio);
    this.#listen(this.#spare);
    this.#restore();
    this.#syncAudio();

    // iPhones only let a page start sound from a touch; touching anything once
    // readies the elements so later tracks can start by themselves.
    addEventListener('pointerdown', () => {
      for (const element of [this.audio, this.#spare]) {
        if (!element.getAttribute('src')) element.load();
      }
      this.#graph?.resume();
    }, { once: true, capture: true });
  }

  get song() {
    return this.queue.current;
  }

  /** The device this one is controlling, or null when this one plays for itself. */
  get remote() {
    return this.#remote;
  }

  get position() {
    if (this.#remote) {
      const { positionMs, localAt, playing } = this.#remote;
      const seconds = (positionMs + (playing ? Math.max(0, Date.now() - localAt) : 0)) / 1000;
      return this.duration ? Math.min(seconds, this.duration) : seconds;
    }
    if (this.#loadedKey === null || !this.#source) return this.#resumeAt;
    return this.#offset + (this.audio.currentTime || 0);
  }

  get duration() {
    return this.song?.duration || (Number.isFinite(this.audio.duration) ? this.audio.duration : 0);
  }

  get volume() {
    return this.#remote ? this.#remote.volume : this.#volume;
  }

  get muted() {
    return this.#remote ? this.#remote.muted : this.#muted;
  }

  /** {format, bitRate} when Navidrome is converting, otherwise null. */
  get converted() {
    return this.#source && this.#source.kind !== 'original' ? this.#source : null;
  }

  /** Frequency data for the visualiser, or null when Web Audio is not in use. */
  get analyser() {
    return this.#graph?.analyser ?? null;
  }

  /** Whether pressing Play would do something. */
  get canStart() {
    return Boolean(this.song || (this.autoplay() && this.lastSong));
  }

  playSongs(songs, { start = 0, shuffle } = {}) {
    if (!songs.length) return;
    if (this.#remote) return this.#remote.play(songs, { start, shuffle });
    if (shuffle !== undefined) {
      this.queue.setShuffle(shuffle);
      // With no track chosen, a shuffled play can open on any of them.
      if (shuffle) start = Math.floor(Math.random() * songs.length);
    }
    this.queue.load(songs, start);
    this.#failures = 0;
    this.#changed();
    this.#load({ autoplay: true });
  }

  playNext(songs) {
    if (this.#remote) return this.#remote.playNext(songs);
    return this.#enqueue(() => this.queue.playNext(chosen(songs)));
  }

  addToQueue(songs) {
    if (this.#remote) return this.#remote.add(songs);
    return this.#enqueue(() => {
      // What you add goes ahead of what autoplay lined up.
      for (let i = this.queue.length - 1; i > this.queue.index; i--) {
        if (this.queue.items[i].song.autoplayed) this.queue.remove(i);
      }
      this.queue.add(chosen(songs));
    });
  }

  jump(index) {
    if (this.#remote) return this.#remote.command('jump', { index });
    if (!this.queue.items[index]) return;
    this.queue.jump(index);
    this.#changed();
    this.#load({ autoplay: true });
  }

  remove(index) {
    if (this.#remote) return this.#remote.command('queue.remove', { index });
    const wasCurrent = this.queue.remove(index);
    this.#changed();
    if (!wasCurrent) return;
    if (this.song) this.#load({ autoplay: this.playing });
    else this.#unload();
  }

  move(from, to) {
    if (this.#remote) return this.#remote.command('queue.move', { from, to });
    this.queue.move(from, to);
    this.#changed();
  }

  clear() {
    if (this.#remote) return this.#remote.command('queue.clear');
    this.queue.clear();
    this.#changed();
    this.#unload();
  }

  toggle() {
    if (this.#remote) return this.#remote.command('toggle');
    if (!this.song) {
      this.#startFromLast();
    } else if (this.#loadedKey === null) {
      this.#load({ autoplay: true, at: this.#resumeAt });
    } else if (this.audio.paused) {
      this.#play();
    } else {
      this.pause();
    }
  }

  pause() {
    if (this.#remote) return this.#remote.command('pause');
    this.#settleFade();
    this.audio.pause();
  }

  /**
   * @param {object} [options]
   * @param {boolean} [options.auto]   the track ended by itself
   * @param {boolean} [options.early]  the end is near: only go if the next track is ready
   * @param {number} [options.fade]    seconds to crossfade over
   */
  async next({ auto = false, early = false, fade = 0 } = {}) {
    if (this.#remote) return this.#remote.command('next');
    if (auto && this.stopAfter) {
      // "Stop after this track": let it finish, then wait on the next one.
      if (early) return;
      this.stopAfter = false;
      const upNext = this.queue.nextIndex({ auto });
      if (upNext !== null && upNext !== this.queue.index) this.queue.jump(upNext);
      this.#changed();
      this.#unload();
      this.emit('sleep');
      return;
    }
    let index = this.queue.nextIndex({ auto });
    // A track that is already waiting takes over at once.
    if (index !== null && (auto || this.playing) && this.#advance(index, fade)) return;
    if (early) return;
    // At the end of the queue, wait for autoplay to add something.
    if (index === null && this.#wantsMore()) {
      this.loading = true;
      this.emit('state');
      await this.#fill();
      index = this.queue.nextIndex({ auto });
      this.loading = false;
    }
    if (index === null) {
      if (auto) this.playing = false;
      this.emit('state');
      return;
    }
    const wasPlaying = auto || this.playing;
    this.queue.jump(index);
    this.#changed();
    this.#load({ autoplay: wasPlaying });
  }

  previous() {
    if (this.#remote) return this.#remote.command('previous');
    const index = this.queue.previousIndex();
    if (this.position > 3 || index === null) return this.seek(0);
    const wasPlaying = this.playing;
    this.queue.jump(index);
    this.#changed();
    return this.#load({ autoplay: wasPlaying });
  }

  seek(seconds) {
    if (!this.song) return;
    if (this.#remote) {
      const target = Math.min(Math.max(seconds, 0), Math.max(this.duration - 0.25, 0));
      this.#remote.positionMs = Math.round(target * 1000);
      this.#remote.localAt = Date.now();
      this.emit('time');
      return this.#remote.command('seek', { positionMs: this.#remote.positionMs });
    }
    this.#settleFade();
    const target = Math.min(Math.max(seconds, 0), Math.max(this.duration - 0.25, 0));
    if (this.#loadedKey === null || !this.#source) {
      this.#resumeAt = target;
    } else if (this.#source.kind === 'original') {
      this.audio.currentTime = target;
    } else {
      // A converted stream has no byte ranges: ask for it again from there.
      if (this.#source.kind === 'stream' && !this.canOffset) return;
      this.#setSource(target);
      if (this.playing) this.#play();
    }
    this.emit('time');
    this.#save();
  }

  setVolume(value) {
    if (this.#remote) {
      this.#remote.volume = Math.min(Math.max(value, 0), 1);
      this.#remote.muted = false;
      this.emit('volume');
      return this.#remote.command('volume', { value: this.#remote.volume });
    }
    this.#volume = Math.min(Math.max(value, 0), 1);
    this.#muted = false;
    this.#applyVolume();
    this.emit('volume');
    this.#save();
  }

  toggleMute() {
    if (this.#remote) {
      this.#remote.muted = !this.#remote.muted;
      this.emit('volume');
      return this.#remote.command('mute', { muted: this.#remote.muted });
    }
    this.#muted = !this.#muted;
    this.#applyVolume();
    this.emit('volume');
    this.#save();
  }

  /** Call when gapless, crossfade, ReplayGain or the equaliser change. */
  applyAudioSettings() {
    this.#syncAudio();
    this.#armTransition();
    this.#preload();
  }

  toggleShuffle() {
    if (this.#remote) return this.#remote.command('shuffle', { on: !this.queue.shuffled });
    this.queue.setShuffle(!this.queue.shuffled);
    this.#changed();
  }

  cycleRepeat() {
    if (this.#remote) {
      return this.#remote.command('repeat', { mode: REPEAT_MODES[(REPEAT_MODES.indexOf(this.queue.repeat) + 1) % REPEAT_MODES.length] });
    }
    this.queue.repeat = REPEAT_MODES[(REPEAT_MODES.indexOf(this.queue.repeat) + 1) % REPEAT_MODES.length];
    this.#changed();
    this.#topUp();
  }

  /** Re-fetches the current track when the quality setting calls for something else. */
  applyQuality() {
    if (this.#loadedKey === null || !this.#source || !this.song) return;
    const plan = planPlayback(this.song, this.quality(), (type) => this.audio.canPlayType(type));
    const same = plan.kind === 'original'
      ? this.#source.kind === 'original'
      : this.#source.wanted === `${plan.format} ${plan.bitRate}`;
    this.#discardNext();
    if (!same) this.#prepare({ autoplay: this.playing, at: this.position });
  }

  /** What crossplay tells other devices: ids and a position, never titles. */
  describe(limit = 5000) {
    const { items, index } = this.queue;
    const start = Math.max(0, Math.min(index - 100, items.length - limit));
    return {
      queue: items.slice(start, start + limit).map((item) => item.song.id),
      index: index < 0 ? -1 : index - start,
      positionMs: Math.round(this.position * 1000),
      playing: this.playing,
      volume: this.#volume,
      muted: this.#muted,
      repeat: this.queue.repeat,
      shuffle: this.queue.shuffled,
    };
  }

  /**
   * Replaces the queue and starts it where another device left off. Unlike
   * playSongs this keeps the order given, and can start paused.
   */
  load(songs, { index = 0, positionMs = 0, play = true, repeat = 'off' } = {}) {
    this.queue.original = null;
    this.queue.load(songs, index);
    this.queue.repeat = REPEAT_MODES.includes(repeat) ? repeat : 'off';
    this.#failures = 0;
    this.#changed();
    if (this.song && play) {
      this.#load({ autoplay: true, at: positionMs / 1000 });
    } else {
      // Shown and ready, but not fetched until Play is pressed.
      this.#unload();
      this.#resumeAt = this.song ? positionMs / 1000 : 0;
    }
  }

  /**
   * Starts showing another device's playback, and sends this player's controls
   * to it. `remote` is {name, command(name, args), play, playNext, add}.
   */
  follow(remote) {
    if (!this.#remote && (this.playing || this.#loadedKey !== null)) {
      const at = this.position;
      this.#unload();
      this.#resumeAt = at;
    }
    this.#remote = {
      positionMs: 0, localAt: Date.now(), playing: false, volume: this.#volume, muted: this.#muted, ...this.#remote, ...remote,
    };
    this.emit('remote');
  }

  /** Brings what the other device reported into this player's queue and clock. */
  show({ songs, index, positionMs, localAt, playing, volume, muted, repeat, shuffle }) {
    if (!this.#remote) return;
    const before = this.queue.current?.id;
    const changedQueue = Boolean(songs);
    if (songs) {
      this.queue.original = null;
      this.queue.load(songs, index);
    } else if (index !== this.queue.index && this.queue.items[index]) {
      this.queue.jump(index);
    }
    this.queue.repeat = REPEAT_MODES.includes(repeat) ? repeat : 'off';
    this.queue.original = shuffle ? this.queue.items.map((item) => item.key) : null;
    Object.assign(this.#remote, { positionMs, localAt, playing, volume, muted });
    this.playing = playing;
    this.loading = false;
    if (changedQueue) this.emit('queue');
    if (changedQueue || before !== this.queue.current?.id) this.emit('track');
    this.emit('state');
    this.emit('time');
    this.emit('volume');
    this.#resumeAt = positionMs / 1000;
    this.#save();
  }

  /** This player is on its own again. It keeps the queue, paused where it was. */
  unfollow() {
    if (!this.#remote) return;
    this.#resumeAt = this.position;
    this.#remote = null;
    this.playing = false;
    this.loading = false;
    this.emit('remote');
    this.emit('state');
    this.emit('time');
    this.emit('volume');
  }

  /** Keeps favourite and rating changes in step with what is queued. */
  updateSong(id, changes) {
    for (const item of this.queue.items) {
      if (item.song.id === id) Object.assign(item.song, changes);
    }
    this.#changed();
  }

  destroy() {
    this.#save();
    this.#sequence += 1;
    this.scrobbler.stop({ keepalive: true });
    clearTimeout(this.#transitionTimer);
    clearTimeout(this.#fade?.timer);
    for (const element of [this.audio, this.#spare]) this.#empty(element);
    this.#graph?.close();
    this.#loadedKey = null;
    this.#source = null;
  }

  /** A song counted as played: the listening history is built from these. */
  #played(params) {
    const song = [this.song, this.lastSong].find((candidate) => candidate?.id === params.id);
    if (song && !song.radio) this.emit('played', { song, time: Number(params.time) || Date.now() });
  }

  #empty(element) {
    element.pause();
    element.removeAttribute('src');
    element.load();
  }

  #enqueue(change) {
    const wasEmpty = !this.song;
    change();
    this.#changed();
    if (wasEmpty) this.#load({ autoplay: true });
  }

  #changed() {
    this.emit('queue');
    this.#save();
    this.#preload();
  }

  /** Bookkeeping for a track that is now the current one. */
  #started(item, at) {
    this.#loadedKey = item.key;
    this.#retries = 0;
    this.lastSong = item.song;
    this.#recent = [...this.#recent, item.song.id].slice(-RECENT_LIMIT);
    this.scrobbler.start(item.song, at);
  }

  /** A new track: tell the server and the screen, then fetch it. */
  #load({ autoplay, at = 0 }) {
    const item = this.queue.items[this.queue.index];
    if (!item) return;
    this.#settleFade();
    this.#started(item, at);
    this.#applyLevels();
    this.#prepare({ autoplay, at });
    this.emit('track');
    this.#topUp();
  }

  // --- Getting the next track ready, and handing over to it ---

  /** Fetches the next track on the spare element, if it is not already. */
  async #preload() {
    const settings = this.audioSettings();
    if (!settings.gapless && !(settings.crossfade > 0)) return this.#discardNext();
    if (this.#fade || !this.playing || !this.#source || this.#loadedKey === null) return undefined;

    const item = this.queue.items[this.queue.nextIndex({ auto: true })];
    if (!item) return this.#discardNext();
    if (this.#next?.key === item.key || this.#preparing === item.key) return undefined;
    this.#discardNext();

    const turn = this.#nextTurn;
    const element = this.#spare;
    this.#preparing = item.key;
    try {
      const plan = planPlayback(item.song, this.quality(), (type) => element.canPlayType(type));
      const source = plan.kind === 'convert' ? await this.#resolve(item.song, plan) : plan;
      if (turn !== this.#nextTurn || this.#fade) return undefined;
      element.src = this.#urlFor(item.song, source, 0).url;
      this.#next = { key: item.key, song: item.song, element, source, offset: 0 };
      this.#setLevel(element, this.#levelFor(item.song));
    } catch {
      // Not ready in time is fine: it will load when its turn comes.
    } finally {
      if (turn === this.#nextTurn) this.#preparing = null;
    }
    return undefined;
  }

  #discardNext() {
    this.#nextTurn += 1;
    this.#preparing = null;
    if (this.#next) this.#empty(this.#next.element);
    this.#next = null;
  }

  /**
   * Makes the waiting track the current one. Returns false if it is not the
   * track that comes next, or is not usable, and nothing has changed.
   */
  #advance(index, fadeSeconds) {
    const item = this.queue.items[index];
    const next = this.#next;
    if (!item || !next || next.key !== item.key || next.element.error || this.#fade) return false;

    const outgoing = this.audio;
    const seconds = this.#graph ? fadeSeconds : 0;
    clearTimeout(this.#transitionTimer);
    this.scrobbler.stop();
    this.queue.jump(index);
    this.audio = next.element;
    this.#spare = outgoing;
    this.#next = null;
    this.#nextTurn += 1;
    this.#source = next.source;
    this.#offset = next.offset;
    this.#resumeAt = 0;
    this.#started(item, 0);

    const level = this.#levelFor(item.song);
    if (seconds > 0) this.#graph.crossfade(this.audio, outgoing, seconds, level);
    else this.#setLevel(this.audio, level);
    // The old track is left to finish, then cleared away.
    this.#fade = { outgoing, timer: setTimeout(() => this.#finishFade(), (seconds || 0.5) * 1000 + 150) };

    this.#changed();
    this.emit('track');
    this.emit('source');
    this.#play();
    this.#topUp();
    return true;
  }

  #finishFade() {
    this.#settleFade();
    this.#preload();
  }

  /** Ends a crossfade now: the old track stops and the new one is at full level. */
  #settleFade() {
    if (!this.#fade) return;
    const { outgoing, timer } = this.#fade;
    clearTimeout(timer);
    this.#fade = null;
    this.#empty(outgoing);
    this.#applyLevels();
  }

  /** Starts the next track a little early, when the settings ask for that. */
  #armTransition() {
    clearTimeout(this.#transitionTimer);
    this.#transitionTimer = 0;
    const audio = this.audio;
    if (!this.#next || this.#fade || audio.paused || !this.#source) return;

    const settings = this.audioSettings();
    // An exact length only comes from the file itself, not from a converted stream.
    const precise = this.#source.kind === 'original' && Number.isFinite(audio.duration) && audio.duration > 0;
    const plan = planTransition({
      remaining: precise ? audio.duration - audio.currentTime : this.duration - this.position,
      precise,
      crossfade: this.#graph ? settings.crossfade : 0,
      gapless: settings.gapless,
      nextDuration: this.#next.song.duration,
    });
    if (!plan || plan.wait > 1.2) return;
    this.#transitionTimer = setTimeout(() => {
      this.#transitionTimer = 0;
      if (this.audio === audio && !audio.paused && this.#next) this.next({ auto: true, early: true, fade: plan.fade });
    }, plan.wait * 1000);
  }

  // --- Volume, ReplayGain and the equaliser ---

  #levelFor(song) {
    const { replayGain, replayGainPreamp } = this.audioSettings();
    return replayGainFactor(song, { mode: replayGain, preamp: replayGainPreamp });
  }

  #setLevel(element, value) {
    this.#graph?.setLevel(element, value);
  }

  /** Puts each element at the level its own track calls for. */
  #applyLevels() {
    if (!this.#graph) return;
    if (!this.#fade && this.song) this.#setLevel(this.audio, this.#levelFor(this.song));
    if (this.#next) this.#setLevel(this.#next.element, this.#levelFor(this.#next.song));
  }

  #applyVolume() {
    if (this.#graph) {
      this.#graph.setMaster(this.#muted ? 0 : this.#volume);
      return;
    }
    for (const element of [this.audio, this.#spare]) {
      element.volume = this.#volume;
      element.muted = this.#muted;
    }
  }

  /** Builds the Web Audio chain the first time a feature needs it. */
  #syncAudio() {
    const settings = this.audioSettings();
    const needed = settings.eq.on || settings.replayGain !== 'off' || settings.crossfade > 0 || settings.visualiser === true;
    if (needed && !this.#graph && !this.#graphFailed) {
      try {
        this.#graph = new AudioGraph([this.audio, this.#spare]);
        // From here the master gain sets the volume; the elements stay at full.
        for (const element of [this.audio, this.#spare]) {
          element.volume = 1;
          element.muted = false;
        }
      } catch {
        this.#graphFailed = true;
      }
    }
    if (!this.#graph) {
      this.#applyVolume();
      return;
    }
    this.#graph.setEqualiser(settings.eq);
    this.#applyVolume();
    this.#applyLevels();
  }

  async #prepare({ autoplay, at }) {
    const turn = ++this.#sequence;
    const { song } = this;
    const plan = planPlayback(song, this.quality(), (type) => this.audio.canPlayType(type));
    this.#source = null;
    this.#resumeAt = at;
    this.loading = autoplay;
    this.emit('state');

    let source = plan;
    if (plan.kind === 'convert') {
      this.audio.pause();
      try {
        source = await this.#resolve(song, plan);
      } catch (error) {
        if (turn === this.#sequence) this.#giveUp(error.message);
        return;
      }
      if (turn !== this.#sequence) return;
    }
    this.#source = source;
    this.#setSource(this.#resumeAt);
    this.emit('source');
    if (autoplay) {
      this.#play();
    } else {
      this.playing = false;
      this.emit('state');
    }
  }

  /** Turns "convert to X" into something fetchable. */
  async #resolve(song, plan) {
    const wanted = `${plan.format} ${plan.bitRate}`;
    if (!this.canDecide) return { ...plan, kind: 'stream', wanted };

    const decision = await api.transcodeDecision(song.id, conversionProfile(plan));
    if (decision.canDirectPlay) return { kind: 'original' };
    if (!decision.canTranscode) throw new Error(decision.errorReason || 'Navidrome cannot convert this file.');
    return {
      kind: 'decided',
      wanted,
      params: decision.transcodeParams,
      format: decision.transcodeStream?.codec ?? plan.format,
      bitRate: Math.round((decision.transcodeStream?.audioBitrate ?? plan.bitRate * 1000) / 1000),
    };
  }

  /** Where to fetch a track from, and how many seconds the server skips. */
  #urlFor(song, source, at) {
    const offset = source.kind === 'original' ? 0 : Math.floor(at);
    if (source.kind === 'decided') {
      return { offset, url: api.transcodeUrl(song.id, { transcodeParams: source.params, offset: offset || undefined }) };
    }
    if (source.kind === 'stream') {
      return {
        offset,
        url: api.streamUrl(song.id, { format: source.format, maxBitRate: source.bitRate, timeOffset: offset || undefined }),
      };
    }
    // "raw" also overrides any conversion set on the player in Navidrome.
    return { offset, url: api.streamUrl(song.id, { format: 'raw' }) };
  }

  #setSource(at) {
    const { url, offset } = this.#urlFor(this.song, this.#source, at);
    this.#offset = offset;
    this.audio.src = url;
    if (this.#source.kind === 'original' && at) this.audio.currentTime = at;
  }

  #play() {
    this.#graph?.resume();
    this.audio.play().catch((error) => {
      // Browsers block sound until the page has been clicked; a new source
      // replacing this one also rejects. Neither is a fault worth reporting.
      if (error.name === 'NotAllowedError') {
        this.playing = false;
        this.loading = false;
        this.emit('state');
      }
    });
  }

  #unload() {
    this.#sequence += 1;
    this.scrobbler.stop();
    clearTimeout(this.#transitionTimer);
    this.#settleFade();
    this.#discardNext();
    this.#empty(this.audio);
    this.#loadedKey = null;
    this.#source = null;
    this.#resumeAt = 0;
    this.playing = false;
    this.loading = false;
    this.emit('track');
    this.emit('state');
  }

  /** The audio element cannot say why it failed, so find out and act on it. */
  async #failed() {
    if (this.#loadedKey === null || !this.#source || !this.song) return;
    const turn = this.#sequence;
    const at = this.position;
    const resume = this.playing || this.loading;
    const retry = () => {
      if (turn !== this.#sequence) return;
      this.#setSource(at);
      if (resume) this.#play();
    };
    const { status, retryAfter } = await api.probe(this.audio.src);
    if (turn !== this.#sequence) return;

    if (status === 429 && this.#retries < 3) {
      // Navidrome limits how much it converts at once.
      this.#retries += 1;
      this.emit('error', `Navidrome is busy converting. Trying again in ${retryAfter} s.`);
      setTimeout(retry, retryAfter * 1000);
    } else if (status === 410 && this.#retries < 3) {
      // The decision expired, usually because the file changed.
      this.#retries += 1;
      this.#prepare({ autoplay: resume, at });
    } else if (this.#source.kind === 'original' && this.#retries < 1) {
      // The browser could not decode the original: ask Navidrome to convert it.
      this.#retries += 1;
      const { bitRate } = this.quality();
      const format = this.audio.canPlayType('audio/ogg; codecs="opus"') ? 'opus' : 'mp3';
      try {
        const source = await this.#resolve(this.song, { kind: 'convert', format, bitRate });
        if (turn !== this.#sequence) return;
        this.#source = source;
      } catch (error) {
        this.#giveUp(error.message);
        return;
      }
      retry();
      this.emit('source');
    } else {
      this.#giveUp();
    }
  }

  #giveUp(reason) {
    this.#failures += 1;
    this.emit('error', `Could not play “${this.song.title}”.${reason ? ` ${reason}` : ''}`);
    // An expired sign-in looks like a broken file; this tells them apart.
    api.session().catch(() => {});
    this.loading = false;
    this.playing = false;
    this.emit('state');
    if (this.#failures < 3) this.next({ auto: true });
  }

  #wantsMore() {
    return Boolean(this.autoplay() && this.queue.repeat === 'off' && this.song);
  }

  /** Adds more as soon as the last queued track starts, so there is no gap. */
  #topUp() {
    if (this.#wantsMore() && this.queue.index === this.queue.length - 1) this.#fill();
  }

  #fill() {
    this.#filling ??= (async () => {
      const seed = this.song;
      const exclude = new Set([...this.#recent, ...this.queue.items.map((item) => item.song.id)]);
      const songs = await this.similar(seed, exclude).catch(() => []);
      // The queue may have been replaced while we were looking.
      if (songs.length && this.song === seed && this.queue.index === this.queue.length - 1) {
        this.queue.add(songs);
        this.#changed();
      }
    })().finally(() => { this.#filling = null; });
    return this.#filling;
  }

  /** Play with nothing queued: songs like the last one heard. */
  async #startFromLast() {
    const seed = this.lastSong;
    if (!seed || !this.autoplay() || this.loading) return;
    this.loading = true;
    this.emit('state');
    const songs = await this.similar(seed, new Set(this.#recent)).catch(() => []);
    this.loading = false;
    if (songs.length && !this.song) this.playSongs(songs);
    else this.emit('state');
  }

  /** Only the element that is playing speaks for the player. */
  #listen(audio) {
    audio.preload = 'auto';
    const current = () => audio === this.audio;
    const state = (playing, loading) => {
      this.playing = playing;
      this.loading = loading;
      this.emit('state');
    };
    audio.addEventListener('playing', () => {
      if (!current()) return;
      this.#failures = 0;
      state(true, false);
      this.scrobbler.playing(this.position);
      this.#preload();
    });
    audio.addEventListener('waiting', () => current() && state(this.playing, true));
    audio.addEventListener('pause', () => {
      // Changing source also fires 'pause', after play() has already been called.
      if (!current() || audio.ended || !audio.paused || !this.#source) return;
      state(false, false);
      this.scrobbler.paused(this.position);
      this.#save();
    });
    audio.addEventListener('timeupdate', () => {
      if (!current() || !this.#source) return;
      this.scrobbler.progress(this.position);
      this.emit('time');
      this.#armTransition();
      if (Date.now() - this.#savedAt > 5000) this.#save();
    });
    audio.addEventListener('ended', () => {
      if (!current()) return;
      this.scrobbler.stop();
      this.next({ auto: true });
    });
    audio.addEventListener('error', () => {
      if (current() && audio.getAttribute('src')) this.#failed();
    });
  }

  #save() {
    this.#savedAt = Date.now();
    try {
      localStorage.setItem(this.storageKey, JSON.stringify({
        queue: this.queue.snapshot(),
        position: this.position,
        volume: this.#volume,
        muted: this.#muted,
        lastSong: this.lastSong,
        savedAt: this.#savedAt,
      }));
    } catch {
      // Storage full or disabled: the queue simply will not survive a reload.
    }
  }

  #restore() {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(this.storageKey));
    } catch {
      saved = null;
    }
    if (!saved) return;
    this.queue.restore(saved.queue);
    this.lastSong = saved.lastSong ?? this.queue.current;
    this.#resumeAt = Number(saved.position) || 0;
    this.restoredAt = Number(saved.savedAt) || 0;
    this.#volume = Number.isFinite(saved.volume) ? Math.min(Math.max(saved.volume, 0), 1) : 1;
    this.#muted = Boolean(saved.muted);
  }
}
