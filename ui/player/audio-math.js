// The arithmetic behind gapless playback, crossfade, ReplayGain and the
// equaliser. Nothing here touches audio, so it can be tested on its own.

/** Tenths of a second matter less than a click: where gapless cannot be exact. */
export const GAPLESS_LEAD = 0.06;
const MAX_BOOST = 4;

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * How much to scale a track so that it plays at a similar loudness to others.
 * Tracks with no ReplayGain tags play as they are. The scale is capped so that
 * the tagged peak does not clip.
 * @param {object} song  with an OpenSubsonic `replayGain` object, if tagged
 * @param {{mode: 'off'|'track'|'album', preamp?: number}} options  preamp in dB
 */
export function replayGainFactor(song, { mode, preamp = 0 }) {
  if (mode === 'off') return 1;
  const tags = song?.replayGain;
  const first = mode === 'album' ? 'album' : 'track';
  const second = first === 'album' ? 'track' : 'album';
  const gain = [tags?.[`${first}Gain`], tags?.[`${second}Gain`]].find(finite);
  if (gain === undefined) return 1;

  let factor = 10 ** ((gain + preamp) / 20);
  const peak = [tags?.[`${first}Peak`], tags?.[`${second}Peak`]].find((value) => finite(value) && value > 0);
  if (peak !== undefined) factor = Math.min(factor, 1 / peak);
  return Math.min(factor, MAX_BOOST);
}

/** Pulls everything down by the biggest boost, so raising a band cannot clip. */
export function equaliserHeadroom(gains) {
  return 10 ** (-Math.max(0, ...gains) / 20);
}

export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [5, 4.5, 3.5, 2, 0.5, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 5.5],
  Vocal: [-2, -2, -1, 0.5, 2.5, 3.5, 3.5, 2, 0, -1],
  Rock: [4, 3, 1.5, -1, -1.5, 0.5, 2.5, 3.5, 4, 4],
  Electronic: [4.5, 3.5, 1, 0, -1.5, 1.5, 0.5, 1, 3.5, 4.5],
  Acoustic: [3.5, 3, 2, 1, 1.5, 1.5, 2.5, 3, 2.5, 1.5],
};

/** The preset these gains are, or null if they are the user's own. */
export function presetFor(gains) {
  const found = Object.entries(EQ_PRESETS).find(([, values]) => values.every((value, i) => value === gains[i]));
  return found ? found[0] : null;
}

/** Gain curves for the two sides of a crossfade; together they keep the loudness steady. */
export function fadeCurves(steps = 64) {
  const incoming = new Float32Array(steps);
  const outgoing = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    incoming[i] = Math.sin((t * Math.PI) / 2);
    outgoing[i] = Math.cos((t * Math.PI) / 2);
  }
  return { incoming, outgoing };
}

/**
 * When to start the next track, as the current one nears its end.
 * @param {object} p
 * @param {number} p.remaining      seconds of the current track left
 * @param {boolean} p.precise       whether `remaining` is exact, rather than from tags
 * @param {number} p.crossfade      seconds, 0 for none
 * @param {boolean} p.gapless
 * @param {number} [p.nextDuration] seconds, if known
 * @returns {{fade: number, wait: number} | null}  fade is 0 for a plain gapless
 *   start; wait is how long from now to start. null: let the track end.
 */
export function planTransition({ remaining, precise, crossfade, gapless, nextDuration }) {
  if (!Number.isFinite(remaining)) return null;
  if (crossfade > 0) {
    // Never fade for longer than half of either track.
    const fade = Math.max(0, Math.min(crossfade, remaining, (nextDuration || crossfade * 2) / 2));
    if (fade >= 0.5) return { fade, wait: Math.max(0, remaining - fade) };
  }
  // Without an exact length, starting early could cut the track short. The
  // next one starts as soon as this one ends instead.
  if (gapless && precise) return { fade: 0, wait: Math.max(0, remaining - GAPLESS_LEAD) };
  return null;
}
