// The host's side of party mode: keeps the party's state, and every couple of
// seconds collects what guests have asked for and adds it to the queue.

import { Emitter } from '../lib/emitter.js';

const POLL_MS = 2500;

export class PartyHost extends Emitter {
  /**
   * @param {object} deps
   * @param {object} deps.remote  {status, start, stop, collect}: the host backend
   * @param {object} deps.player  anything with `song` and `addToQueue(songs)` / `playSongs(songs)`
   * @param {(id: string) => Promise<object>} deps.loadSong
   */
  constructor({ remote, player, loadSong, timers = { set: setInterval, clear: clearInterval } }) {
    super();
    this.remote = remote;
    this.player = player;
    this.loadSong = loadSong;
    this.timers = timers;
    this.state = { active: false };
    this.recent = [];
    this.#timer = null;
    this.#busy = false;
  }

  #timer;
  #busy;

  async refresh() {
    this.#set(await this.remote.status());
    return this.state;
  }

  async start(options) {
    this.recent = [];
    this.#set(await this.remote.start(options));
    return this.state;
  }

  async stop() {
    this.#set(await this.remote.stop());
  }

  #set(state) {
    this.state = state;
    if (state.active && !this.#timer) this.#timer = this.timers.set(() => this.poll(), POLL_MS);
    if (!state.active && this.#timer) {
      this.timers.clear(this.#timer);
      this.#timer = null;
    }
    this.emit('change', state);
  }

  async poll() {
    if (this.#busy || !this.state.active) return;
    this.#busy = true;
    try {
      const { active, requests } = await this.remote.collect();
      if (!active) {
        this.#set({ ...this.state, active: false });
        return;
      }
      for (const request of requests) await this.#add(request);
    } catch {
      // The connection may be down for a moment; the next round tries again.
    } finally {
      this.#busy = false;
    }
  }

  async #add(request) {
    let song;
    try {
      song = await this.loadSong(request.id);
    } catch {
      return;
    }
    if (!song) return;
    const idle = !this.player.song;
    await (idle ? this.player.playSongs([song]) : this.player.addToQueue([song]));
    this.recent = [{ ...request, at: Date.now() }, ...this.recent].slice(0, 20);
    this.emit('request', request);
    this.emit('change', this.state);
  }

  close() {
    if (this.#timer) this.timers.clear(this.#timer);
    this.#timer = null;
  }
}
