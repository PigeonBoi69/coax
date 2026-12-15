// The crossplay protocol, as code. The relay and the interface both use this
// file, so what one sends is what the other accepts. PROTOCOL.md describes the
// same thing for other apps.
//
// Messages are JSON text frames: {"t": "<type>", ...}. A device sends track ids
// and positions, never audio and never titles; every device streams from
// Navidrome itself.

export const PROTOCOL_VERSION = 1;
export const RELAY_PATH = '/relay';

export const LIMITS = {
  queue: 5000,
  idLength: 64,
  nameLength: 40,
  devices: 16,
  maxPayload: 512 * 1024,
  maxPositionMs: 48 * 3_600_000,
};

/** WebSocket close codes the relay uses (4000-4999 are free for applications). */
export const CLOSE = {
  replaced: 4001,     // the same device connected again
  unauthorized: 4003, // not signed in, or the login was refused
  protocol: 4004,     // not a message this relay understands, or no hello in time
  rate: 4008,         // too many messages
  full: 4009,         // too many devices for one account
  insecure: 4010,     // HTTPS is needed
  unreachable: 4011,  // the desktop backend could not reach the relay
};

export const DEVICE_TYPES = ['web', 'desktop', 'phone', 'android', 'other'];
export const REPEAT_MODES = ['off', 'all', 'one'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
export const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= LIMITS.idLength;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const whole = (value, min, max) => (Number.isFinite(Number(value)) ? clamp(Math.round(Number(value)), min, max) : null);

export function sanitizeIds(input) {
  if (!Array.isArray(input) || input.length > LIMITS.queue) return null;
  return input.every(isId) ? input : null;
}

export function sanitizeDevice(input) {
  if (!isObject(input) || !isId(input.id)) return null;
  const name = String(input.name ?? '').trim().slice(0, LIMITS.nameLength);
  return {
    id: input.id,
    name: name || 'Device',
    type: DEVICE_TYPES.includes(input.type) ? input.type : 'other',
    // A device that cannot play only controls others.
    canPlay: input.canPlay !== false,
  };
}

/** What a playing device reports: where it is in which songs. Null if malformed. */
export function sanitizeState(input) {
  if (!isObject(input)) return null;
  const queue = sanitizeIds(input.queue);
  if (!queue) return null;
  const index = whole(input.index, -1, queue.length - 1);
  const positionMs = whole(input.positionMs, 0, LIMITS.maxPositionMs);
  if (index === null || positionMs === null) return null;
  return {
    queue,
    index: queue.length ? Math.max(index, 0) : -1,
    positionMs,
    playing: input.playing === true,
    volume: Number.isFinite(Number(input.volume)) ? clamp(Number(input.volume), 0, 1) : 1,
    muted: input.muted === true,
    repeat: REPEAT_MODES.includes(input.repeat) ? input.repeat : 'off',
    shuffle: input.shuffle === true,
  };
}

// What a controller may ask the playing device to do, and the arguments each takes.
const COMMANDS = {
  play: () => ({}),
  pause: () => ({}),
  toggle: () => ({}),
  next: () => ({}),
  previous: () => ({}),
  seek: (a) => {
    const positionMs = whole(a.positionMs, 0, LIMITS.maxPositionMs);
    return positionMs === null ? null : { positionMs };
  },
  volume: (a) => (Number.isFinite(Number(a.value)) ? { value: clamp(Number(a.value), 0, 1) } : null),
  mute: (a) => (typeof a.muted === 'boolean' ? { muted: a.muted } : null),
  shuffle: (a) => (typeof a.on === 'boolean' ? { on: a.on } : null),
  repeat: (a) => (REPEAT_MODES.includes(a.mode) ? { mode: a.mode } : null),
  jump: (a) => {
    const index = whole(a.index, 0, LIMITS.queue);
    return index === null ? null : { index };
  },
  'queue.set': (a) => {
    const ids = sanitizeIds(a.ids);
    const index = whole(a.index ?? 0, 0, LIMITS.queue);
    const positionMs = whole(a.positionMs ?? 0, 0, LIMITS.maxPositionMs);
    return ids && index !== null && positionMs !== null ? { ids, index, positionMs, play: a.play !== false } : null;
  },
  'queue.add': (a) => {
    const ids = sanitizeIds(a.ids);
    return ids && ids.length ? { ids } : null;
  },
  'queue.next': (a) => {
    const ids = sanitizeIds(a.ids);
    return ids && ids.length ? { ids } : null;
  },
  'queue.remove': (a) => {
    const index = whole(a.index, 0, LIMITS.queue);
    return index === null ? null : { index };
  },
  'queue.move': (a) => {
    const from = whole(a.from, 0, LIMITS.queue);
    const to = whole(a.to, 0, LIMITS.queue);
    return from === null || to === null ? null : { from, to };
  },
  'queue.clear': () => ({}),
};

export const COMMAND_NAMES = Object.keys(COMMANDS);

/** {cmd, args} with arguments cleaned, or null if it is not a command we know. */
export function sanitizeCommand(cmd, args) {
  if (typeof cmd !== 'string' || !Object.hasOwn(COMMANDS, cmd)) return null;
  const clean = COMMANDS[cmd](isObject(args) ? args : {});
  return clean ? { cmd, args: clean } : null;
}

/** An optional reference a sender uses to match a reply to its request. */
export const sanitizeRef = (ref) => (typeof ref === 'string' && ref.length <= 32 ? ref : undefined);

/**
 * Where a playing device has got to by `now`, given a state reported at `at`.
 * Both times are on the relay's clock.
 */
export function estimatePosition(state, at, now) {
  if (!state.playing) return state.positionMs;
  return Math.round(state.positionMs + Math.max(0, now - at));
}

/** Turns an address someone typed into the relay's WebSocket URL, or null. */
export function relayUrlFrom(input) {
  let text = String(input ?? '').trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const secure = { 'https:': 'wss:', 'wss:': 'wss:' }[url.protocol];
  const plain = { 'http:': 'ws:', 'ws:': 'ws:' }[url.protocol];
  if (!secure && !plain) return null;
  if (url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${secure ?? plain}//${url.host}${path.endsWith(RELAY_PATH) ? path : `${path}${RELAY_PATH}`}`;
}
