// What a settings document may contain. The server uses this too, so whatever
// is saved for an account is always well formed.

import { sanitizeShortcuts } from '../lib/shortcuts.js';
import { relayUrlFrom } from '../relay/protocol.js';

export const THEMES = {
  bnc: 'BNC',
  sunset: 'Sunset',
  aurora: 'Aurora',
  midnight: 'Midnight OLED',
  light: 'Clean Light',
  retro: 'Retro',
  glass: 'Glass',
};

/** Colours the theme editor can override, as CSS variable names. */
export const CUSTOM_COLOURS = {
  '--bg': 'Background',
  '--bg-raised': 'Panels',
  '--text': 'Text',
  '--accent': 'Accent',
  '--accent-2': 'Second accent',
};

export const QUALITY_MODES = { original: 'Original', auto: 'Auto', opus: 'Opus', mp3: 'MP3' };
export const BITRATES = [64, 96, 128, 160, 192, 256, 320];

export const DOWNLOAD_MODES = { original: 'Original', opus: 'Opus', mp3: 'MP3' };
/** Storage limits in gigabytes; 0 means no limit. */
export const STORAGE_LIMITS = [0, 2, 5, 10, 25, 50, 100, 250, 500];

export const REPLAY_GAIN_MODES = { off: 'Off', track: 'Track', album: 'Album' };
export const MAX_CROSSFADE = 12;
export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LIMIT = 12;
export const PREAMP_LIMIT = 12;

export const DEFAULTS = Object.freeze({
  theme: 'bnc',
  custom: {},
  density: 'comfortable',
  playerBar: 'bottom',
  layout: 'grid',
  autoplay: true,
  gapless: true,
  crossfade: 0,
  replayGain: 'off',
  replayGainPreamp: 0,
  eq: { on: false, gains: EQ_BANDS.map(() => 0) },
  visualiser: false,
  notifications: false,
  quality: {
    lan: { mode: 'original', bitRate: 320 },
    remote: { mode: 'auto', bitRate: 192 },
  },
  downloads: { mode: 'original', bitRate: 192, limitGb: 0, keepPinned: false },
  // The relay a desktop app joins. The web app is its own relay and ignores this.
  crossplay: { url: '' },
  // Only the keys that differ from the defaults in lib/shortcuts.js.
  shortcuts: {},
});

const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

// Only plain hex colours, so an imported theme cannot smuggle in anything else.
export const isColour = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function quality(input, fallback) {
  return {
    mode: oneOf(input?.mode, Object.keys(QUALITY_MODES), fallback.mode),
    bitRate: oneOf(Number(input?.bitRate), BITRATES, fallback.bitRate),
  };
}

function downloads(input) {
  const fallback = DEFAULTS.downloads;
  return {
    mode: oneOf(input?.mode, Object.keys(DOWNLOAD_MODES), fallback.mode),
    bitRate: oneOf(Number(input?.bitRate), BITRATES, fallback.bitRate),
    limitGb: oneOf(Number(input?.limitGb), STORAGE_LIMITS, fallback.limitGb),
    keepPinned: input?.keepPinned === true,
  };
}

function crossplay(input) {
  const url = typeof input?.url === 'string' ? input.url.trim().slice(0, 200) : '';
  return { url: relayUrlFrom(url) ? url : '' };
}

export function sanitizeCustom(input) {
  return Object.fromEntries(
    Object.entries(input ?? {}).filter(([name, value]) => Object.hasOwn(CUSTOM_COLOURS, name) && isColour(value)),
  );
}

/** A number in range, to the nearest half, or the fallback if it is not one. */
function within(value, limit, fallback, step = 0.5) {
  const number = Number(value);
  if (value === null || value === '' || !Number.isFinite(number)) return fallback;
  return Math.round(Math.min(limit, Math.max(-limit, number)) / step) * step;
}

function equaliser(input) {
  const gains = Array.isArray(input?.gains) ? input.gains : [];
  return {
    on: input?.on === true,
    gains: EQ_BANDS.map((_, i) => within(gains[i], EQ_LIMIT, 0)),
  };
}

export function sanitizeSettings(input) {
  return {
    theme: oneOf(input?.theme, Object.keys(THEMES), DEFAULTS.theme),
    custom: sanitizeCustom(input?.custom),
    density: oneOf(input?.density, ['comfortable', 'compact'], DEFAULTS.density),
    playerBar: oneOf(input?.playerBar, ['bottom', 'top'], DEFAULTS.playerBar),
    layout: oneOf(input?.layout, ['grid', 'list'], DEFAULTS.layout),
    autoplay: typeof input?.autoplay === 'boolean' ? input.autoplay : DEFAULTS.autoplay,
    gapless: typeof input?.gapless === 'boolean' ? input.gapless : DEFAULTS.gapless,
    crossfade: Math.round(Math.min(MAX_CROSSFADE, Math.max(0, within(input?.crossfade, MAX_CROSSFADE, 0, 1)))),
    replayGain: oneOf(input?.replayGain, Object.keys(REPLAY_GAIN_MODES), DEFAULTS.replayGain),
    replayGainPreamp: within(input?.replayGainPreamp, PREAMP_LIMIT, 0),
    eq: equaliser(input?.eq),
    visualiser: input?.visualiser === true,
    notifications: input?.notifications === true,
    quality: {
      lan: quality(input?.quality?.lan, DEFAULTS.quality.lan),
      remote: quality(input?.quality?.remote, DEFAULTS.quality.remote),
    },
    downloads: downloads(input?.downloads),
    crossplay: crossplay(input?.crossplay),
    shortcuts: sanitizeShortcuts(input?.shortcuts),
  };
}
