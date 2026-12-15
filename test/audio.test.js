import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  EQ_PRESETS, equaliserHeadroom, fadeCurves, GAPLESS_LEAD, planTransition, presetFor, replayGainFactor,
} from '../ui/player/audio-math.js';
import { DEFAULTS, EQ_BANDS, sanitizeSettings } from '../ui/settings/schema.js';

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not near ${expected}`);

describe('ReplayGain', () => {
  const tagged = { replayGain: { trackGain: -6, albumGain: -3, trackPeak: 0.8, albumPeak: 0.9 } };

  test('does nothing when off, or when a track has no tags', () => {
    assert.equal(replayGainFactor(tagged, { mode: 'off' }), 1);
    assert.equal(replayGainFactor({}, { mode: 'track', preamp: 6 }), 1);
    assert.equal(replayGainFactor({ replayGain: {} }, { mode: 'album' }), 1);
  });

  test('uses the track or the album gain as asked', () => {
    near(replayGainFactor(tagged, { mode: 'track' }), 10 ** (-6 / 20));
    near(replayGainFactor(tagged, { mode: 'album' }), 10 ** (-3 / 20));
  });

  test('falls back to the other kind of tag', () => {
    near(replayGainFactor({ replayGain: { trackGain: -4 } }, { mode: 'album' }), 10 ** (-4 / 20));
    near(replayGainFactor({ replayGain: { albumGain: -2 } }, { mode: 'track' }), 10 ** (-2 / 20));
  });

  test('adds the preamp', () => {
    near(replayGainFactor(tagged, { mode: 'track', preamp: 3 }), 10 ** (-3 / 20));
  });

  test('never lets the tagged peak clip', () => {
    const quiet = { replayGain: { trackGain: 9, trackPeak: 0.5 } };
    assert.equal(replayGainFactor(quiet, { mode: 'track' }), 2);
  });

  test('caps a huge boost', () => {
    assert.equal(replayGainFactor({ replayGain: { trackGain: 30 } }, { mode: 'track' }), 4);
  });
});

describe('equaliser', () => {
  test('lowers the volume by the biggest boost, and not at all for cuts', () => {
    near(equaliserHeadroom([0, 6, -3, 0, 0, 0, 0, 0, 0, 0]), 10 ** (-6 / 20));
    assert.equal(equaliserHeadroom([-4, -2, 0, 0, 0, 0, 0, 0, 0, 0]), 1);
  });

  test('presets have a value for every band, and are recognised', () => {
    for (const [name, gains] of Object.entries(EQ_PRESETS)) {
      assert.equal(gains.length, EQ_BANDS.length, name);
      assert.equal(presetFor(gains), name);
    }
    assert.equal(presetFor([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]), null);
  });

  test('settings keep to ten bands within 12 dB', () => {
    const { eq } = sanitizeSettings({ eq: { on: true, gains: [20, -20, 'x', 1.26, null] } });
    assert.equal(eq.on, true);
    assert.deepEqual(eq.gains, [12, -12, 0, 1.5, 0, 0, 0, 0, 0, 0]);
    assert.equal(sanitizeSettings({ eq: { on: 'yes' } }).eq.on, false);
  });

  test('audio settings have safe defaults and limits', () => {
    const settings = sanitizeSettings({ crossfade: 99, replayGain: 'loud', replayGainPreamp: 50, gapless: 'no' });
    assert.deepEqual(
      [settings.crossfade, settings.replayGain, settings.replayGainPreamp, settings.gapless],
      [12, DEFAULTS.replayGain, 12, true],
    );
    assert.equal(sanitizeSettings({ crossfade: -3 }).crossfade, 0);
  });
});

describe('crossfade curves', () => {
  test('keep the loudness steady and meet at the ends', () => {
    const { incoming, outgoing } = fadeCurves(33);
    assert.equal(incoming[0], 0);
    assert.equal(outgoing[0], 1);
    near(incoming.at(-1), 1);
    near(outgoing.at(-1), 0);
    incoming.forEach((value, i) => near(value ** 2 + outgoing[i] ** 2, 1, 1e-5));
  });
});

describe('when to start the next track', () => {
  const base = { remaining: 30, precise: true, crossfade: 0, gapless: true, nextDuration: 200 };

  test('waits until just before the end for a gapless start', () => {
    const plan = planTransition(base);
    assert.equal(plan.fade, 0);
    near(plan.wait, 30 - GAPLESS_LEAD);
    near(planTransition({ ...base, remaining: 0.03 }).wait, 0);
  });

  test('starts a crossfade early by its length', () => {
    assert.deepEqual(planTransition({ ...base, crossfade: 5 }), { fade: 5, wait: 25 });
  });

  test('fades for no longer than half of either track', () => {
    assert.equal(planTransition({ ...base, crossfade: 10, nextDuration: 8 }).fade, 4);
    assert.equal(planTransition({ ...base, crossfade: 10, remaining: 3 }).fade, 3);
  });

  test('does not guess when the length is not exact', () => {
    assert.equal(planTransition({ ...base, precise: false }), null);
    // A crossfade can still be planned from the tagged length.
    assert.equal(planTransition({ ...base, precise: false, crossfade: 4 }).fade, 4);
  });

  test('does nothing when both are off', () => {
    assert.equal(planTransition({ ...base, gapless: false }), null);
    assert.equal(planTransition({ ...base, remaining: Number.NaN }), null);
  });
});
