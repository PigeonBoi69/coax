// Connects the queue to an audio element.

import { api } from '../data/client.js';
import { Emitter } from '../lib/emitter.js';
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

  /**
   * @param {object} options
   * @param {string|number} options.accountKey
   * @param {object} options.extensions   what the server supports
   * @param {() => {mode: string, bitRate: number}} options.quality
   * @param {() => boolean} options.autoplay
   * @param {(seed: object, exclude: Set<string>) => Promise<object[]>} options.similar
   */
  constructor({ accountKey, extensions = {}, quality, autoplay, similar }) {
    super();
    this.storageKey = `coax.player.${accountKey}`;
    this.canDecide = Object.hasOwn(extensions, 'transcoding');
    this.canOffset = Object.hasOwn(extensions, 'transcodeOffset');
    this.quality = quality;
    this.autoplay = autoplay;
    this.similar = similar;
    this.scrobbler = new Scrobbler({
      canReport: Object.hasOwn(extensions, 'playbackReport'),
      send: (endpoint, params, options) => api.send(endpoint, params, options).catch(() => {}),
    });
    this.#listen();
    this.#restore();

    // iPhones only let a page start sound from a touch; touching anything once
    // readies the element so later tracks can start by themselves.
    addEventListener('pointerdown', () => {
      if (!this.audio.getAttribute('src')) this.audio.load();
    }, { once: true, capture: true });
  }

  get song() {
    return this.queue.current;
  }

  get position() {
    if (this.#loadedKey === null || !this.#source) return this.#resumeAt;
    return this.#offset + (this.audio.currentTime || 0);
  }

  get duration() {
    return this.song?.duration || (Number.isFinite(this.audio.duration) ? this.audio.duration : 0);
  }

  get volume() {
    return this.audio.volume;
  }

  get muted() {
    return this.audio.muted;
  }

  /** {format, bitRate} when Navidrome is converting, otherwise null. */
  get converted() {
    return this.#source && this.#source.kind !== 'original' ? this.#source : null;
  }

  /** Whether pressing Play would do something. */
  get canStart() {
    return Boolean(this.song || (this.autoplay() && this.lastSong));
  }

  playSongs(songs, { start = 0, shuffle } = {}) {
    if (!songs.length) return;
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
    this.#enqueue(() => this.queue.playNext(chosen(songs)));
  }

  addToQueue(songs) {
    this.#enqueue(() => {
      // What you add goes ahead of what autoplay lined up.
      for (let i = this.queue.length - 1; i > this.queue.index; i--) {
        if (this.queue.items[i].song.autoplayed) this.queue.remove(i);
      }
      this.queue.add(chosen(songs));
    });
  }

  jump(index) {
    if (!this.queue.items[index]) return;
    this.queue.jump(index);
    this.#changed();
    this.#load({ autoplay: true });
  }

  remove(index) {
    const wasCurrent = this.queue.remove(index);
    this.#changed();
    if (!wasCurrent) return;
    if (this.song) this.#load({ autoplay: this.playing });
    else this.#unload();
  }

  move(from, to) {
    this.queue.move(from, to);
    this.#changed();
  }

  clear() {
    this.queue.clear();
    this.#changed();
    this.#unload();
  }

  toggle() {
    if (!this.song) {
      this.#startFromLast();
    } else if (this.#loadedKey === null) {
      this.#load({ autoplay: true, at: this.#resumeAt });
    } else if (this.audio.paused) {
      this.#play();
    } else {
      this.audio.pause();
    }
  }

  pause() {
    this.audio.pause();
  }

  async next({ auto = false } = {}) {
    let index = this.queue.nextIndex({ auto });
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
    const index = this.queue.previousIndex();
    if (this.position > 3 || index === null) return this.seek(0);
    const wasPlaying = this.playing;
    this.queue.jump(index);
    this.#changed();
    return this.#load({ autoplay: wasPlaying });
  }

  seek(seconds) {
    if (!this.song) return;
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
    this.audio.volume = Math.min(Math.max(value, 0), 1);
    this.audio.muted = false;
    this.emit('volume');
    this.#save();
  }

  toggleMute() {
    this.audio.muted = !this.audio.muted;
    this.emit('volume');
    this.#save();
  }

  toggleShuffle() {
    this.queue.setShuffle(!this.queue.shuffled);
    this.#changed();
  }

  cycleRepeat() {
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
    if (!same) this.#prepare({ autoplay: this.playing, at: this.position });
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
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.#loadedKey = null;
    this.#source = null;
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
  }

  /** A new track: tell the server and the screen, then fetch it. */
  #load({ autoplay, at = 0 }) {
    const item = this.queue.items[this.queue.index];
    if (!item) return;
    this.#loadedKey = item.key;
    this.#retries = 0;
    this.lastSong = item.song;
    this.#recent = [...this.#recent, item.song.id].slice(-RECENT_LIMIT);
    this.scrobbler.start(item.song, at);
    this.#prepare({ autoplay, at });
    this.emit('track');
    this.#topUp();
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

  #setSource(at) {
    const { id } = this.song;
    const source = this.#source;
    this.#offset = source.kind === 'original' ? 0 : Math.floor(at);
    if (source.kind === 'decided') {
      this.audio.src = api.transcodeUrl(id, { transcodeParams: source.params, offset: this.#offset || undefined });
    } else if (source.kind === 'stream') {
      this.audio.src = api.streamUrl(id, {
        format: source.format,
        maxBitRate: source.bitRate,
        timeOffset: this.#offset || undefined,
      });
    } else {
      // "raw" also overrides any conversion set on the player in Navidrome.
      this.audio.src = api.streamUrl(id, { format: 'raw' });
      if (at) this.audio.currentTime = at;
    }
  }

  #play() {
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
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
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

  #listen() {
    const { audio } = this;
    audio.preload = 'auto';
    const state = (playing, loading) => {
      this.playing = playing;
      this.loading = loading;
      this.emit('state');
    };
    audio.addEventListener('playing', () => {
      this.#failures = 0;
      state(true, false);
      this.scrobbler.playing(this.position);
    });
    audio.addEventListener('waiting', () => state(this.playing, true));
    audio.addEventListener('pause', () => {
      // Changing source also fires 'pause', after play() has already been called.
      if (audio.ended || !audio.paused || !this.#source) return;
      state(false, false);
      this.scrobbler.paused(this.position);
      this.#save();
    });
    audio.addEventListener('timeupdate', () => {
      if (!this.#source) return;
      this.scrobbler.progress(this.position);
      this.emit('time');
      if (Date.now() - this.#savedAt > 5000) this.#save();
    });
    audio.addEventListener('ended', () => {
      this.scrobbler.stop();
      this.next({ auto: true });
    });
    audio.addEventListener('error', () => {
      if (audio.getAttribute('src')) this.#failed();
    });
  }

  #save() {
    this.#savedAt = Date.now();
    try {
      localStorage.setItem(this.storageKey, JSON.stringify({
        queue: this.queue.snapshot(),
        position: this.position,
        volume: this.audio.volume,
        muted: this.audio.muted,
        lastSong: this.lastSong,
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
    this.audio.volume = Number.isFinite(saved.volume) ? saved.volume : 1;
    this.audio.muted = Boolean(saved.muted);
  }
}
