// Tells Navidrome what is playing, counting each play exactly once.
//
// Where the server has reportPlayback it is used for "now playing", always with
// ignoreScrobble, and the play count comes from scrobble alone. Using both
// without that flag would count every play twice.

export const PLAY_THRESHOLD_SECONDS = 240;

/** Half the track or four minutes of actual listening, whichever comes first. */
export function countsAsPlay(listened, duration) {
  if (!duration) return listened >= PLAY_THRESHOLD_SECONDS;
  return listened >= Math.min(duration / 2, PLAY_THRESHOLD_SECONDS);
}

export class Scrobbler {
  #song = null;
  #listened = 0;
  #lastPosition = 0;
  #startedAt = 0;
  #counted = false;

  constructor({ send, canReport, now = Date.now }) {
    this.send = send;
    this.canReport = canReport;
    this.now = now;
  }

  start(song, position = 0) {
    this.stop();
    // A radio station has no play count to keep.
    if (song.radio) return;
    this.#song = song;
    this.#listened = 0;
    this.#lastPosition = position;
    this.#startedAt = this.now();
    this.#counted = false;
    if (this.canReport) this.#report('starting', position);
    else this.send('scrobble', { id: song.id, submission: false });
  }

  playing(position) {
    this.#report('playing', position);
  }

  paused(position) {
    this.#report('paused', position);
  }

  /** Called as audio advances. Jumps (seeks) are not counted as listening. */
  progress(position) {
    if (!this.#song) return;
    const step = position - this.#lastPosition;
    if (step > 0 && step < 3) this.#listened += step;
    this.#lastPosition = position;
    if (!this.#counted && countsAsPlay(this.#listened, this.#song.duration)) {
      this.#counted = true;
      this.send('scrobble', { id: this.#song.id, submission: true, time: this.#startedAt });
    }
  }

  stop(options) {
    if (!this.#song) return;
    this.#report('stopped', this.#lastPosition, options);
    this.#song = null;
  }

  #report(state, position, options) {
    if (!this.#song || !this.canReport) return;
    this.send('reportPlayback', {
      mediaId: this.#song.id,
      mediaType: 'song',
      positionMs: Math.round(position * 1000),
      state,
      ignoreScrobble: true,
    }, options);
  }
}
