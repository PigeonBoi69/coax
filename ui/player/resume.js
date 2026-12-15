// "Resume where you left off", through Navidrome's saved play queue.
//
// This works without the crossplay relay, and so also when the relay is down:
// the queue and position are saved to the server as you listen, and a device
// that has nothing newer of its own picks them up when it opens.
//
// Where the server has the index-based calls they are used, because a queue can
// hold the same song twice and "the current song" is then ambiguous.

const SAVE_AFTER = 3000;
const SAVE_EVERY = 30_000;
const CHECK_EVERY = 30_000;
const MAX_SONGS = 1000;
/** A little slack, so this device's own save never looks like someone else's. */
const NEWER_BY = 5000;

export class ResumeSync {
  #timer = 0;
  #lastSaved = '';
  #lastPosition = 0;
  #savedAt = 0;
  #checkedAt = 0;
  #offs = [];
  #stopped = false;

  /**
   * @param {object} options
   * @param {import('./player.js').Player} options.player
   * @param {{get: Function, send: Function}} options.api
   * @param {object} options.extensions
   * @param {() => boolean} [options.active]   false while something else is in charge (offline)
   */
  constructor({ player, api, extensions = {}, active = () => true, now = () => Date.now(), timers = globalThis }) {
    this.player = player;
    this.api = api;
    this.indexed = Object.hasOwn(extensions, 'indexBasedQueue');
    this.active = active;
    this.now = now;
    this.timers = timers;
  }

  start() {
    for (const event of ['queue', 'track', 'state']) this.#offs.push(this.player.on(event, () => this.#soon()));
    return this.check({ startup: true });
  }

  stop() {
    this.#stopped = true;
    this.timers.clearTimeout(this.#timer);
    for (const off of this.#offs.splice(0)) off();
  }

  #soon() {
    if (this.#stopped) return;
    this.timers.clearTimeout(this.#timer);
    this.#timer = this.timers.setTimeout(() => this.save(), SAVE_AFTER);
  }

  /** Saves now. `keepalive` lets a request outlive a closing page. */
  async save({ keepalive = false } = {}) {
    const { player } = this;
    if (this.#stopped || !this.active() || player.remote || !player.queue.length) return;
    const { items, index } = player.queue;
    const from = Math.max(0, Math.min(index - 100, items.length - MAX_SONGS));
    const ids = items.slice(from, from + MAX_SONGS).map((item) => item.song.id);
    const current = index - from;
    const position = Math.round(player.position * 1000);
    const fingerprint = `${ids.join(',')}|${current}`;
    // While playing, the position moves on its own; save it now and then.
    const due = player.playing && this.now() - this.#savedAt >= SAVE_EVERY;
    if (fingerprint === this.#lastSaved && !due && Math.abs(position - this.#lastPosition) <= 10_000) return;
    this.#lastSaved = fingerprint;
    this.#lastPosition = position;
    this.#savedAt = this.now();
    const params = this.indexed
      ? { id: ids, currentIndex: current, position }
      : { id: ids, current: ids[current], position };
    try {
      await this.api.send(this.indexed ? 'savePlayQueueByIndex' : 'savePlayQueue', params, { keepalive });
    } catch {
      // Not worth interrupting anyone: the next change tries again.
      this.#lastSaved = '';
    }
    if (player.playing && !this.#stopped) {
      this.timers.clearTimeout(this.#timer);
      this.#timer = this.timers.setTimeout(() => this.save(), SAVE_EVERY);
    }
  }

  /**
   * Looks at what the server has and, if it is newer than this device's own
   * queue and nothing is playing, shows it, paused where it was.
   * Returns whether it changed the queue.
   */
  async check({ startup = false } = {}) {
    const { player } = this;
    if (this.#stopped || !this.active() || player.remote || player.playing) return false;
    if (!startup && this.now() - this.#checkedAt < CHECK_EVERY) return false;
    this.#checkedAt = this.now();

    let saved;
    try {
      const body = await this.api.get(this.indexed ? 'getPlayQueueByIndex' : 'getPlayQueue');
      saved = body.playQueueByIndex ?? body.playQueue;
    } catch {
      return false;
    }
    if (!saved?.entry?.length) return false;
    // Whatever happened while the answer was on its way wins.
    if (this.#stopped || player.playing || player.remote || !this.active()) return false;

    const changed = Date.parse(saved.changed) || 0;
    const mine = Math.max(player.restoredAt || 0, this.#savedAt);
    if (player.queue.length > 0 && changed <= mine + NEWER_BY) return false;

    const { entry } = saved;
    let index = Number.isInteger(saved.currentIndex) ? saved.currentIndex : entry.findIndex((song) => song.id === saved.current);
    if (!entry[index]) index = 0;
    player.load(entry, { index, positionMs: Number(saved.position) || 0, play: false });
    this.#lastSaved = `${entry.map((song) => song.id).join(',')}|${index}`;
    return true;
  }
}
