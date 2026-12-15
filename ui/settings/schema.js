// What a settings document may contain. The server uses this too, so whatever
// is saved for an account is always well formed.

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

export const DEFAULTS = Object.freeze({
  theme: 'bnc',
  custom: {},
  density: 'comfortable',
  playerBar: 'bottom',
  layout: 'grid',
  autoplay: true,
  quality: {
    lan: { mode: 'original', bitRate: 320 },
    remote: { mode: 'auto', bitRate: 192 },
  },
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

export function sanitizeCustom(input) {
  return Object.fromEntries(
    Object.entries(input ?? {}).filter(([name, value]) => Object.hasOwn(CUSTOM_COLOURS, name) && isColour(value)),
  );
}

export function sanitizeSettings(input) {
  return {
    theme: oneOf(input?.theme, Object.keys(THEMES), DEFAULTS.theme),
    custom: sanitizeCustom(input?.custom),
    density: oneOf(input?.density, ['comfortable', 'compact'], DEFAULTS.density),
    playerBar: oneOf(input?.playerBar, ['bottom', 'top'], DEFAULTS.playerBar),
    layout: oneOf(input?.layout, ['grid', 'list'], DEFAULTS.layout),
    autoplay: typeof input?.autoplay === 'boolean' ? input.autoplay : DEFAULTS.autoplay,
    quality: {
      lan: quality(input?.quality?.lan, DEFAULTS.quality.lan),
      remote: quality(input?.quality?.remote, DEFAULTS.quality.remote),
    },
  };
}
