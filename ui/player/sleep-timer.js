// Sleep timer: stops playback after a set time, fading the last few seconds,
// or after the current track.

import { Emitter } from '../lib/emitter.js';

export const SLEEP_MINUTES = [15, 30, 45, 60, 90];
const FADE_MS = 10_000;
const TICK_MS = 500;

export class SleepTimer extends Emitter {
  #endsAt = 0;
  #timer = 0;
  #from = null; // volume before the fade began

  constructor({ player, now = () => Date.now(), timers = globalThis }) {
    super();
    this.player = player;
    this.now = now;
    this.timers = timers;
    // The track ended and playback waited: the timer has done its job.
    player.on('sleep', () => this.emit('change'));
  }

  /** {kind: 'time', endsAt} or {kind: 'track'} while running, otherwise null. */
  get active() {
    if (this.#endsAt) return { kind: 'time', endsAt: this.#endsAt };
    if (this.player.stopAfter) return { kind: 'track' };
    return null;
  }

  get remainingMs() {
    return this.#endsAt ? Math.max(0, this.#endsAt - this.now()) : 0;
  }

  startMinutes(minutes) {
    this.cancel();
    this.#endsAt = this.now() + minutes * 60_000;
    this.#timer = this.timers.setInterval(() => this.#tick(), TICK_MS);
    this.emit('change');
  }

  stopAfterTrack() {
    this.cancel();
    this.player.stopAfter = true;
    this.emit('change');
  }

  cancel() {
    this.timers.clearInterval(this.#timer);
    this.#timer = 0;
    this.#endsAt = 0;
    this.player.stopAfter = false;
    if (this.#from !== null) {
      this.player.setVolume(this.#from);
      this.#from = null;
    }
    this.emit('change');
  }

  #tick() {
    const left = this.remainingMs;
    if (left > FADE_MS) {
      this.emit('tick');
      return;
    }
    if (left > 0) {
      this.#from ??= this.player.volume;
      this.player.setVolume(this.#from * (left / FADE_MS));
      this.emit('tick');
      return;
    }
    const restore = this.#from ?? this.player.volume;
    this.timers.clearInterval(this.#timer);
    this.#timer = 0;
    this.#endsAt = 0;
    this.#from = null;
    this.player.pause();
    this.player.setVolume(restore);
    this.emit('change');
  }
}

/** "24 min", "0:45" or "End of track", for the badge. */
export function sleepLabel(timer) {
  const active = timer.active;
  if (!active) return '';
  if (active.kind === 'track') return 'Stops after this track';
  const seconds = Math.ceil(timer.remainingMs / 1000);
  return seconds >= 90 ? `Sleep in ${Math.ceil(seconds / 60)} min` : `Sleep in ${seconds} s`;
}
