// The play queue, with no knowledge of audio or the page.
//
// `items` is always the order things will actually play in, so what you see is
// what you get. Turning shuffle on reorders what is still to come and remembers
// the original order; turning it off restores it around the current track.

let nextKey = 1;
const wrap = (song) => ({ key: nextKey++, song });

export const REPEAT_MODES = ['off', 'all', 'one'];

function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export class Queue {
  items = [];
  index = -1;
  repeat = 'off';
  /** Keys in unshuffled order while shuffle is on, otherwise null. */
  original = null;

  constructor({ random = Math.random } = {}) {
    this.random = random;
  }

  get current() {
    return this.items[this.index]?.song ?? null;
  }

  get shuffled() {
    return this.original !== null;
  }

  get length() {
    return this.items.length;
  }

  /** Replaces the queue, ready to play `songs[start]`. */
  load(songs, start = 0) {
    const items = songs.map(wrap);
    this.index = items.length ? Math.min(Math.max(start, 0), items.length - 1) : -1;
    this.items = items;
    if (this.original) {
      this.original = items.map((item) => item.key);
      if (items.length) {
        const first = items[this.index];
        this.items = [first, ...shuffled(items.filter((item) => item !== first), this.random)];
        this.index = 0;
      }
    }
  }

  setShuffle(on) {
    if (on === this.shuffled) return;
    if (on) {
      this.original = this.items.map((item) => item.key);
      const upTo = this.index + 1;
      this.items = [...this.items.slice(0, upTo), ...shuffled(this.items.slice(upTo), this.random)];
    } else {
      const playing = this.items[this.index];
      const rank = new Map(this.original.map((key, i) => [key, i]));
      this.items = [...this.items].sort((a, b) => rank.get(a.key) - rank.get(b.key));
      this.index = playing ? this.items.indexOf(playing) : -1;
      this.original = null;
    }
  }

  playNext(songs) {
    const added = songs.map(wrap);
    if (this.original) {
      const playing = this.items[this.index];
      const at = playing ? this.original.indexOf(playing.key) + 1 : 0;
      this.original.splice(at, 0, ...added.map((item) => item.key));
    }
    this.items.splice(this.index + 1, 0, ...added);
    if (this.index < 0 && this.items.length) this.index = 0;
  }

  add(songs) {
    const added = songs.map(wrap);
    this.original?.push(...added.map((item) => item.key));
    this.items = this.items.concat(added);
    if (this.index < 0 && this.items.length) this.index = 0;
  }

  /** Returns true when the track that was current has gone. */
  remove(index) {
    const [gone] = this.items.splice(index, 1);
    if (!gone) return false;
    if (this.original) this.original = this.original.filter((key) => key !== gone.key);
    const wasCurrent = index === this.index;
    if (index < this.index) this.index -= 1;
    if (this.index >= this.items.length) this.index = this.items.length - 1;
    return wasCurrent;
  }

  /** Moves an entry so that it ends up at position `to`. */
  move(from, to) {
    if (from === to || !this.items[from]) return;
    const playing = this.items[this.index];
    const [item] = this.items.splice(from, 1);
    this.items.splice(Math.min(Math.max(to, 0), this.items.length), 0, item);
    this.index = playing ? this.items.indexOf(playing) : -1;
  }

  clear() {
    this.items = [];
    this.index = -1;
    if (this.original) this.original = [];
  }

  jump(index) {
    if (this.items[index]) this.index = index;
    return this.current;
  }

  /**
   * Where playback goes after the current track, or null to stop. `auto` means
   * the track ended by itself; pressing Next always leaves a repeated track.
   */
  nextIndex({ auto = false } = {}) {
    if (this.index < 0) return null;
    if (auto && this.repeat === 'one') return this.index;
    if (this.index + 1 < this.items.length) return this.index + 1;
    return this.repeat === 'all' ? 0 : null;
  }

  previousIndex() {
    if (this.index > 0) return this.index - 1;
    return this.repeat === 'all' && this.items.length ? this.items.length - 1 : null;
  }

  /** A plain object for storage. Long queues are cut to a window around now. */
  snapshot(limit = 1000) {
    const start = Math.max(0, Math.min(this.index - 100, this.items.length - limit));
    const items = this.items.slice(start, start + limit);
    const keys = new Map(items.map((item, i) => [item.key, i]));
    return {
      songs: items.map((item) => item.song),
      index: this.index - start,
      repeat: this.repeat,
      original: this.original?.filter((key) => keys.has(key)).map((key) => keys.get(key)) ?? null,
    };
  }

  restore(data) {
    if (!Array.isArray(data?.songs)) return;
    this.items = data.songs.map(wrap);
    this.index = this.items[data.index] ? data.index : this.items.length ? 0 : -1;
    this.repeat = REPEAT_MODES.includes(data.repeat) ? data.repeat : 'off';
    this.original = Array.isArray(data.original)
      ? data.original.map((i) => this.items[i]?.key).filter(Boolean)
      : null;
  }
}
