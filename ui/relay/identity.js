// Who this device is to the relay: a stable id, a name the person can change,
// and a kind. Nothing here leaves the device except as part of `hello`.

const ID_KEY = 'coax.device.id';
const NAME_KEY = 'coax.device.name';

const randomId = () => (globalThis.crypto?.randomUUID?.() ?? `d${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`);

/** A readable default such as "Firefox on Windows", from the user agent. */
export function guessName(userAgent = '', { desktop = false, os = 'web' } = {}) {
  if (desktop) return `Coax on ${{ darwin: 'Mac', win32: 'Windows' }[os] ?? 'desktop'}`;
  const system = /iPhone/.test(userAgent) ? 'iPhone'
    : /iPad/.test(userAgent) ? 'iPad'
      : /Android/.test(userAgent) ? 'Android'
        : /Windows/.test(userAgent) ? 'Windows'
          : /Mac OS X|Macintosh/.test(userAgent) ? 'Mac'
            : /Linux|X11/.test(userAgent) ? 'Linux' : '';
  const browser = /Edg\//.test(userAgent) ? 'Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
      : /Firefox\//.test(userAgent) ? 'Firefox'
        : /Chrome\/|CriOS/.test(userAgent) ? 'Chrome'
          : /Safari\//.test(userAgent) ? 'Safari' : 'Browser';
  return system ? `${browser} on ${system}` : browser;
}

export function guessType(userAgent = '', { desktop = false } = {}) {
  if (desktop) return 'desktop';
  return /iPhone|iPad|Android/.test(userAgent) ? 'phone' : 'web';
}

/**
 * The desktop app keeps its id for good. A browser tab keeps one for the life
 * of the tab, so two tabs are two devices rather than fighting over one.
 */
export function deviceIdentity({
  platform, userAgent = globalThis.navigator?.userAgent ?? '', local = globalThis.localStorage, session = globalThis.sessionStorage,
}) {
  const store = platform.desktop ? local : session;
  const read = (storage, key) => {
    try {
      return storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const write = (storage, key, value) => {
    try {
      storage?.setItem(key, value);
    } catch {
      // Private browsing: the id lasts as long as this page.
    }
  };

  let id = read(store, ID_KEY);
  if (!id) {
    id = randomId();
    write(store, ID_KEY, id);
  }
  const fallback = guessName(userAgent, platform);
  return {
    id,
    type: guessType(userAgent, platform),
    get name() {
      return (read(local, NAME_KEY) || fallback).slice(0, 40);
    },
    set name(value) {
      const text = String(value).trim().slice(0, 40);
      write(local, NAME_KEY, text);
    },
    fallbackName: fallback,
    describe() {
      return { id, name: this.name, type: this.type, canPlay: true };
    },
  };
}
