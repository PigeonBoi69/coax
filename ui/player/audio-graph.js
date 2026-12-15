// The Web Audio chain: each audio element -> its own gain (ReplayGain and
// crossfade) -> equaliser -> master volume -> speakers.
//
// It is only built when a feature needs it. An element routed through Web Audio
// cannot be taken out again, and some phones pause Web Audio when the screen
// locks, so people who use none of these features keep plain playback.

import { EQ_BANDS } from '../settings/schema.js';
import { equaliserHeadroom, fadeCurves } from './audio-math.js';

const SMOOTH = 0.02;

export class AudioGraph {
  #ctx;
  #master;
  #headroom;
  #filters;
  #analyser = null;
  #gains = new Map();
  #levels = new Map();

  constructor(elements) {
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Context) throw new Error('Web Audio is not available here.');
    this.#ctx = new Context({ latencyHint: 'playback' });

    this.#headroom = this.#ctx.createGain();
    this.#filters = EQ_BANDS.map((frequency) => {
      const filter = this.#ctx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = frequency;
      filter.Q.value = 1.41; // about an octave wide
      return filter;
    });
    this.#master = this.#ctx.createGain();
    [this.#headroom, ...this.#filters, this.#master, this.#ctx.destination]
      .reduce((from, to) => (from.connect(to), to));

    // A side branch for the visualiser; it does not change what is heard.
    this.#analyser = this.#ctx.createAnalyser?.() ?? null;
    if (this.#analyser) {
      this.#analyser.fftSize = 256;
      this.#analyser.smoothingTimeConstant = 0.8;
      this.#filters.at(-1).connect(this.#analyser);
    }

    for (const element of elements) {
      const gain = this.#ctx.createGain();
      this.#ctx.createMediaElementSource(element).connect(gain);
      gain.connect(this.#headroom);
      this.#gains.set(element, gain);
      this.#levels.set(element, 1);
    }
  }

  get analyser() {
    return this.#analyser;
  }

  /** Browsers start the context suspended until the page has been used. */
  resume() {
    if (this.#ctx.state !== 'running') this.#ctx.resume().catch(() => {});
  }

  setMaster(value) {
    this.#master.gain.setTargetAtTime(value, this.#ctx.currentTime, 0.015);
  }

  setEqualiser({ on, gains }) {
    const now = this.#ctx.currentTime;
    this.#filters.forEach((filter, i) => filter.gain.setTargetAtTime(on ? gains[i] : 0, now, SMOOTH));
    this.#headroom.gain.setTargetAtTime(on ? equaliserHeadroom(gains) : 1, now, SMOOTH);
  }

  /** Sets one element's level at once, ending any fade it was in. */
  setLevel(element, value) {
    const gain = this.#gains.get(element).gain;
    const now = this.#ctx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(value, now);
    this.#levels.set(element, value);
  }

  /** Brings `incoming` up to its level while `outgoing` goes to silence. */
  crossfade(incoming, outgoing, seconds, incomingLevel) {
    const now = this.#ctx.currentTime;
    const curves = fadeCurves();
    const scaled = (curve, level) => curve.map((value) => value * level);
    const start = (element, curve) => {
      const gain = this.#gains.get(element).gain;
      gain.cancelScheduledValues(now);
      gain.setValueCurveAtTime(curve, now, seconds);
    };
    start(incoming, scaled(curves.incoming, incomingLevel));
    start(outgoing, scaled(curves.outgoing, this.#levels.get(outgoing) ?? 1));
    this.#levels.set(incoming, incomingLevel);
  }

  close() {
    this.#ctx.close().catch(() => {});
  }
}
