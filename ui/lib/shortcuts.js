// The keyboard shortcuts that can be changed, and how a key press is matched
// to one. A combination is written "Mod+Shift+K": Mod is Ctrl, or Cmd on a Mac.

export const ACTIONS = [
  { id: 'play-pause', label: 'Play or pause', key: 'Space' },
  { id: 'next', label: 'Next track', key: 'Shift+ArrowRight' },
  { id: 'previous', label: 'Previous track', key: 'Shift+ArrowLeft' },
  { id: 'volume-up', label: 'Volume up', key: 'Shift+ArrowUp' },
  { id: 'volume-down', label: 'Volume down', key: 'Shift+ArrowDown' },
  { id: 'mute', label: 'Mute', key: 'M' },
  { id: 'shuffle', label: 'Shuffle', key: 'S' },
  { id: 'repeat', label: 'Repeat', key: 'R' },
  { id: 'favourite', label: 'Favourite the playing song', key: 'L' },
  { id: 'queue', label: 'Show or hide the queue', key: 'Q' },
  { id: 'search', label: 'Search', key: '/' },
  { id: 'palette', label: 'Command palette', key: 'Mod+K' },
];

export const DEFAULT_KEYS = Object.fromEntries(ACTIONS.map(({ id, key }) => [id, key]));
export const ACTION_IDS = ACTIONS.map(({ id }) => id);

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'CapsLock']);

/** The combination a key event stands for, or null for a bare modifier. */
export function comboOf(event) {
  if (MODIFIER_KEYS.has(event.key)) return null;
  let name = event.code === 'Space' ? 'Space' : event.key;
  if (name.length === 1) name = name.toUpperCase();
  const parts = [];
  if (event.ctrlKey || event.metaKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey && name.length > 1) parts.push('Shift');
  // "?" and "/" already say whether Shift was held.
  return [...parts, name].join('+');
}

/** Which action a key event triggers, given the person's own choices. */
export function actionFor(event, custom = {}) {
  const combo = comboOf(event);
  if (!combo) return null;
  return ACTIONS.find(({ id }) => (custom[id] ?? DEFAULT_KEYS[id]) === combo)?.id ?? null;
}

/** A combination written for people: "Cmd K" on a Mac, "Ctrl + K" elsewhere. */
export function showCombo(combo, mac = false) {
  const names = { Mod: mac ? '⌘' : 'Ctrl', Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift', ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓' };
  if (combo === 'None') return 'None';
  return combo.split('+').map((part) => names[part] ?? part).join(mac ? ' ' : ' + ');
}

/** 'None' means the key was given to something else and this action has none. */
/** Only known actions and well-formed combinations survive. */
export function sanitizeShortcuts(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const id of ACTION_IDS) {
    const combo = input[id];
    if (combo === 'None') out[id] = 'None';
    else if (typeof combo === 'string' && /^(?:(?:Mod|Alt|Shift)\+){0,3}[^+\s]{1,20}$|^(?:(?:Mod|Alt|Shift)\+){0,3}\+$/.test(combo) && combo !== DEFAULT_KEYS[id]) {
      out[id] = combo;
    }
  }
  return out;
}
