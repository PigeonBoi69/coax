// The crossplay relay: lets one person's devices see and control each other,
// like Spotify Connect. It passes small messages (ids, positions, commands)
// between devices that belong to the same Navidrome account. It never touches
// audio: each device streams from Navidrome for itself.
//
// Who someone is comes from one of two places, both checked here:
//   - the session cookie of the web app, when the socket is opened from its page
//   - a Navidrome login in the first message, which the relay checks against
//     the server (this is how the desktop app and other apps join)
//
// Everything lives in memory. If the relay restarts, devices reconnect and
// announce themselves again.

import { createHash } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { AddressError, parseServerUrl } from '../core/address-policy.js';
import { discover, Navidrome, SubsonicError } from '../core/subsonic.js';
import {
  CLOSE, estimatePosition, LIMITS, PROTOCOL_VERSION, RELAY_PATH, relayUrlFrom, sanitizeCommand, sanitizeDevice,
  sanitizeRef, sanitizeState,
} from '../ui/relay/protocol.js';
import { readCookie, SESSION_COOKIE } from './http-utils.js';
import { isLoopbackName } from './security.js';

const VERIFIED_FOR_MS = 5 * 60_000;
const BUCKET = { capacity: 60, perSecond: 30 };
const EMPTY_STATE = { queue: [], index: -1, positionMs: 0, playing: false, volume: 1, muted: false, repeat: 'off', shuffle: false };

class Denied extends Error {
  constructor(message) {
    super(message);
    this.name = 'Denied';
  }
}

export function createRelay({
  policy, store, limiter, trustProxy = false, now = Date.now, bridge = null, recheckMs = 60_000,
  graceMs = 120_000, helloMs = 10_000, releaseMs = 3000, keepMs = 30 * 60_000, maxRooms = 10_000,
}) {
  const rooms = new Map();
  const verified = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.maxPayload });
  const timers = new Set();

  const later = (ms, fn) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timer.unref();
    timers.add(timer);
    return timer;
  };
  const cancel = (timer) => {
    if (!timer) return;
    clearTimeout(timer);
    timers.delete(timer);
  };

  const keyOf = (serverUrl, username) => `${policy.locked || serverUrl}\n${username.toLowerCase()}`;

  // --- Working out who is connecting ---

  function clientAddress(req) {
    if (trustProxy) {
      const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((part) => part.trim()).filter(Boolean);
      const count = typeof trustProxy === 'number' ? trustProxy : 1;
      if (hops.length) return hops[Math.max(0, hops.length - count)];
    }
    return req.socket.remoteAddress ?? '';
  }

  const isSecure = (req) => Boolean(req.socket.encrypted)
    || (Boolean(trustProxy) && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https');

  function fromCookie(req) {
    const token = readCookie(req, SESSION_COOKIE);
    const session = store.session(token);
    if (!session) return null;
    try {
      policy.guard(session.serverUrl);
    } catch {
      return null;
    }
    return { key: keyOf(session.serverUrl, session.username), username: session.username, token, account: session };
  }

  async function fromLogin(auth, address) {
    const given = auth && typeof auth === 'object' ? auth : {};
    const text = (value) => (typeof value === 'string' ? value : '');
    const apiKey = text(given.apiKey).trim();
    const username = text(given.username).trim();
    if (!apiKey && !(username && text(given.token) && text(given.salt))) throw new Denied('Sign in with a Navidrome account.');

    let serverUrl;
    try {
      serverUrl = parseServerUrl(policy.locked || given.server);
    } catch (error) {
      throw new Denied(error.message);
    }
    const creds = apiKey ? { apiKey } : { username, token: text(given.token), salt: text(given.salt) };
    const limitKey = `${serverUrl}\n${apiKey ? 'api-key' : username.toLowerCase()}`;
    if (limiter.retryAfter(address, limitKey)) throw new Denied('Too many failed attempts. Try again later.');

    const cacheKey = createHash('sha256').update(`${serverUrl}\n${JSON.stringify(creds)}`).digest('hex');
    const known = verified.get(cacheKey);
    if (known && known.until > now()) return known.principal;

    try {
      const found = await discover(serverUrl, policy);
      if (apiKey && !found.extensions.apiKeyAuthentication) throw new Denied('This Navidrome server does not accept API keys.');
      const navidrome = new Navidrome({ baseUrl: found.baseUrl, auth: creds, extensions: found.extensions, policy });
      let name = username;
      if (apiKey) name = (await navidrome.call('tokenInfo')).tokenInfo.username;
      else await navidrome.call('ping');
      const principal = { key: keyOf(found.baseUrl, name), username: name };
      limiter.succeed(address, limitKey);
      if (verified.size > 1000) verified.clear();
      verified.set(cacheKey, { principal, until: now() + VERIFIED_FOR_MS });
      return principal;
    } catch (error) {
      if (error instanceof Denied) throw error;
      if (error instanceof SubsonicError && error.isAuthFailure) {
        limiter.fail(address, limitKey);
        throw new Denied('Navidrome did not accept that login.');
      }
      if (error instanceof AddressError) throw new Denied(error.message);
      throw new Denied('Could not check the login with Navidrome.');
    }
  }

  // --- Sending ---

  const send = (conn, message) => {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(message));
  };
  const everyone = (room, message, except) => {
    for (const conn of room.conns.values()) if (conn.device.id !== except) send(conn, message);
  };
  const listed = (room) => [...room.conns.values()].map(({ device }) => ({ ...device, active: device.id === room.activeId }));
  const announceDevices = (room) => everyone(room, { t: 'devices', devices: listed(room) });
  const activeMessage = (room) => ({
    t: 'active', deviceId: room.activeId, online: room.activeId !== null && room.conns.has(room.activeId),
  });
  const failure = (conn, ref, code, message) => send(conn, { t: 'error', ref, code, message });

  const now_ = () => now();

  function lastEstimate(room) {
    if (!room.last) return null;
    return { ...room.last.state, positionMs: estimatePosition(room.last.state, room.last.at, now_()) };
  }

  // --- Rooms: one per account ---

  function roomFor(principal) {
    let room = rooms.get(principal.key);
    if (!room) {
      if (rooms.size >= maxRooms) return null;
      room = { key: principal.key, username: principal.username, conns: new Map(), activeId: null, last: null, grace: null, idle: null, busy: Promise.resolve() };
      rooms.set(principal.key, room);
    }
    cancel(room.idle);
    room.idle = null;
    return room;
  }

  function setActive(room, id) {
    cancel(room.grace);
    room.grace = null;
    room.activeId = id;
  }

  function leave(conn) {
    const { room } = conn;
    if (!room || room.conns.get(conn.device.id) !== conn) return;
    room.conns.delete(conn.device.id);
    if (room.activeId === conn.device.id) {
      // It may only have lost its connection: it keeps its place for a while.
      if (room.last) room.last = { state: { ...lastEstimate(room), playing: false }, at: now_() };
      cancel(room.grace);
      room.grace = later(graceMs, () => {
        if (room.activeId === conn.device.id && !room.conns.has(conn.device.id)) {
          room.activeId = null;
          everyone(room, activeMessage(room));
        }
      });
      everyone(room, activeMessage(room));
    }
    announceDevices(room);
    if (!room.conns.size) {
      room.idle = later(keepMs, () => {
        if (!room.conns.size) rooms.delete(room.key);
      });
    }
  }

  // --- What devices may say ---

  function onState(conn, message) {
    const { room } = conn;
    if (room.activeId !== conn.device.id) {
      send(conn, activeMessage(room));
      return;
    }
    const state = sanitizeState(message.state);
    if (!state) return failure(conn, undefined, 'bad-state', 'That is not a playback state.');
    room.last = { state, at: now_() };
    everyone(room, { t: 'state', from: conn.device.id, state, at: room.last.at }, conn.device.id);
    return undefined;
  }

  function onPosition(conn, message) {
    const { room } = conn;
    if (room.activeId !== conn.device.id || !room.last) return;
    const positionMs = Number(message.positionMs);
    if (!Number.isFinite(positionMs) || positionMs < 0 || positionMs > LIMITS.maxPositionMs) return;
    room.last = { state: { ...room.last.state, positionMs: Math.round(positionMs), playing: message.playing === true }, at: now_() };
    everyone(room, {
      t: 'position', from: conn.device.id, positionMs: room.last.state.positionMs, playing: room.last.state.playing, at: room.last.at,
    }, conn.device.id);
  }

  function onClaim(conn, message) {
    const { room } = conn;
    if (!conn.device.canPlay) return failure(conn, undefined, 'cannot-play', 'This device cannot play.');
    const previous = room.activeId;
    setActive(room, conn.device.id);
    const state = message.state === undefined ? null : sanitizeState(message.state);
    if (state) room.last = { state, at: now_() };
    if (previous && previous !== conn.device.id) {
      const old = room.conns.get(previous);
      if (old) send(old, { t: 'yield', by: conn.device.id });
    }
    everyone(room, activeMessage(room));
    if (state) everyone(room, { t: 'state', from: conn.device.id, state, at: room.last.at }, conn.device.id);
  }

  function onCommand(conn, message) {
    const { room } = conn;
    const ref = sanitizeRef(message.ref);
    const command = sanitizeCommand(message.cmd, message.args);
    if (!command) return failure(conn, ref, 'bad-command', 'That is not a command this relay knows.');
    if (room.activeId === null) return failure(conn, ref, 'no-active-device', 'Nothing is playing on any device.');
    // Naming the target stops a command meant for one device reaching another after a transfer.
    if (typeof message.to === 'string' && message.to !== room.activeId) {
      return failure(conn, ref, 'not-active', 'That device is no longer the one playing.');
    }
    const target = room.conns.get(room.activeId);
    if (!target) return failure(conn, ref, 'device-offline', 'The playing device is offline.');
    send(target, { t: 'command', from: conn.device.id, ref, ...command });
    return undefined;
  }

  function onAck(conn, message) {
    const origin = conn.room.conns.get(String(message.to));
    if (origin) send(origin, { t: 'ack', from: conn.device.id, ref: sanitizeRef(message.ref), ok: message.ok !== false, error: typeof message.error === 'string' ? message.error.slice(0, 200) : undefined });
  }

  /** Asks the playing device to stop and say where it got to. */
  function release(room) {
    const old = room.conns.get(room.activeId);
    if (!old) return Promise.resolve(lastEstimate(room));
    const ref = `r${now_().toString(36)}`;
    return new Promise((resolve) => {
      const timer = later(releaseMs, () => {
        old.pending.delete(ref);
        resolve(lastEstimate(room));
      });
      old.pending.set(ref, (state) => {
        cancel(timer);
        resolve(state);
      });
      send(old, { t: 'release', ref });
    });
  }

  function onReleased(conn, message) {
    const resolve = conn.pending.get(message.ref);
    if (!resolve) return;
    conn.pending.delete(message.ref);
    resolve(sanitizeState(message.state) ?? lastEstimate(conn.room));
  }

  function onTransfer(conn, message) {
    const { room } = conn;
    const ref = sanitizeRef(message.ref);
    room.busy = room.busy.then(async () => {
      const target = room.conns.get(String(message.to));
      if (!target) return failure(conn, ref, 'device-offline', 'That device is offline.');
      if (!target.device.canPlay) return failure(conn, ref, 'cannot-play', 'That device cannot play.');
      const override = message.state === undefined ? null : sanitizeState(message.state);
      if (message.state !== undefined && !override) return failure(conn, ref, 'bad-state', 'That is not a playback state.');
      if (target.device.id === room.activeId && !override) return send(conn, { t: 'ack', ref, ok: true });

      let state;
      if (room.activeId !== null && room.activeId !== target.device.id) {
        const from = room.conns.get(room.activeId);
        state = await release(room);
        // Whether it answered or not, it must stop.
        if (from) send(from, { t: 'yield', by: target.device.id });
      } else {
        state = lastEstimate(room);
      }
      state = override ?? state ?? EMPTY_STATE;
      if (!room.conns.has(target.device.id)) return failure(conn, ref, 'device-offline', 'That device went offline.');

      setActive(room, target.device.id);
      const play = typeof message.play === 'boolean' ? message.play : state.playing;
      room.last = { state: { ...state, playing: play }, at: now_() };
      send(target, { t: 'take', ref, state, play, from: conn.device.id });
      everyone(room, activeMessage(room));
      send(conn, { t: 'ack', ref, ok: true });
      return undefined;
    }).catch(() => {});
  }

  function onRename(conn, message) {
    const device = sanitizeDevice({ ...conn.device, name: message.name });
    if (!device) return;
    conn.device = device;
    announceDevices(conn.room);
  }

  async function onHello(conn, message, principal) {
    if (message.v !== PROTOCOL_VERSION) {
      conn.ws.close(CLOSE.protocol, 'This relay speaks protocol version 1.');
      return;
    }
    const device = sanitizeDevice(message.device);
    if (!device) {
      conn.ws.close(CLOSE.protocol, 'Say which device this is.');
      return;
    }
    let who = principal;
    if (!who) {
      try {
        who = await fromLogin(message.auth, conn.address);
      } catch (error) {
        send(conn, { t: 'error', code: 'unauthorized', message: error.message });
        conn.ws.close(CLOSE.unauthorized, 'Not signed in.');
        return;
      }
    }
    if (conn.ws.readyState !== conn.ws.OPEN) return;

    const room = roomFor(who);
    if (!room) {
      conn.ws.close(CLOSE.full, 'This relay is busy.');
      return;
    }
    const existing = room.conns.get(device.id);
    if (!existing && room.conns.size >= LIMITS.devices) {
      conn.ws.close(CLOSE.full, 'Too many devices.');
      return;
    }
    conn.device = device;
    conn.room = room;
    conn.helloDone = true;
    cancel(conn.helloTimer);
    // The same device coming back (after sleep, say) replaces its stale socket.
    room.conns.set(device.id, conn);
    if (existing) {
      existing.room = null;
      existing.ws.close(CLOSE.replaced, 'This device connected again.');
    }
    if (room.activeId === device.id) {
      cancel(room.grace);
      room.grace = null;
    }
    send(conn, {
      t: 'welcome',
      v: PROTOCOL_VERSION,
      deviceId: device.id,
      username: room.username,
      now: now_(),
      devices: listed(room),
      active: room.activeId === null ? null : {
        deviceId: room.activeId,
        online: room.conns.has(room.activeId),
        state: room.last?.state ?? null,
        at: room.last?.at ?? null,
      },
    });
    announceDevices(room);
  }

  const HANDLERS = {
    state: onState, position: onPosition, claim: onClaim, command: onCommand, ack: onAck, released: onReleased,
    transfer: onTransfer, device: onRename,
  };

  /**
   * The desktop app does not hold a relay itself: its own backend passes the
   * connection on to the relay the person chose, adding the login it keeps, so
   * the interface never handles a password.
   */
  function bridgeTo(ws, principal) {
    const target = relayUrlFrom(bridge(principal.account));
    if (!target) {
      ws.close(CLOSE.protocol, 'Enter the relay address in Settings, Devices.');
      return;
    }
    const upstream = new WebSocket(target, { handshakeTimeout: 10_000, maxPayload: LIMITS.maxPayload, followRedirects: false });
    const waiting = [];
    upstream.on('open', () => {
      for (const frame of waiting.splice(0)) upstream.send(frame);
    });
    upstream.on('message', (data, isBinary) => {
      if (!isBinary && ws.readyState === ws.OPEN) ws.send(data.toString('utf8'));
    });
    upstream.on('error', () => {});
    upstream.on('unexpected-response', (request, response) => {
      response.resume();
      ws.close(CLOSE.unreachable, `The relay answered ${response.statusCode}.`);
    });
    upstream.on('close', (code, reason) => {
      if (ws.readyState !== ws.OPEN) return;
      if (code >= 4000 && code < 5000) ws.close(code, reason.toString('utf8').slice(0, 100));
      else ws.close(CLOSE.unreachable, 'Could not reach the relay.');
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return ws.close(CLOSE.protocol, 'Text only.');
      let frame = data.toString('utf8');
      try {
        const message = JSON.parse(frame);
        if (message?.t === 'hello') {
          const { account } = principal;
          frame = JSON.stringify({ ...message, auth: { server: account.serverUrl, ...account.auth } });
        }
      } catch {
        // Passed on as it is; the relay will say what is wrong with it.
      }
      if (upstream.readyState === WebSocket.OPEN) upstream.send(frame);
      else if (upstream.readyState === WebSocket.CONNECTING) waiting.push(frame);
      return undefined;
    });
    ws.on('close', () => upstream.terminate());
    ws.on('error', () => {});
  }

  function connect(ws, req, principal) {
    if (principal && bridge) {
      watchSession(ws, principal);
      bridgeTo(ws, principal);
      return;
    }
    const conn = {
      ws, device: null, room: null, helloDone: false, pending: new Map(), address: clientAddress(req),
      tokens: BUCKET.capacity, refilled: now_(), strikes: 0, helloTimer: null,
    };
    conn.helloTimer = later(helloMs, () => {
      if (!conn.helloDone) ws.close(CLOSE.protocol, 'No hello in time.');
    });
    let queue = Promise.resolve();

    ws.on('message', (data, isBinary) => {
      if (isBinary) return ws.close(CLOSE.protocol, 'Text only.');
      const elapsed = (now_() - conn.refilled) / 1000;
      conn.tokens = Math.min(BUCKET.capacity, conn.tokens + elapsed * BUCKET.perSecond);
      conn.refilled = now_();
      if (conn.tokens < 1) return ws.close(CLOSE.rate, 'Too many messages.');
      conn.tokens -= 1;

      let message;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        message = null;
      }
      if (!message || typeof message !== 'object' || typeof message.t !== 'string') {
        conn.strikes += 1;
        if (conn.strikes > 5) return ws.close(CLOSE.protocol, 'Not understood.');
        return send(conn, { t: 'error', code: 'bad-message', message: 'Messages are JSON objects with a "t" field.' });
      }
      if (message.t === 'ping') return send(conn, { t: 'pong', now: now_() });

      // Messages are handled in order, even while a login is being checked.
      queue = queue.then(async () => {
        if (message.t === 'hello') {
          if (!conn.helloDone) await onHello(conn, message, principal);
        } else if (!conn.helloDone) {
          ws.close(CLOSE.protocol, 'Say hello first.');
        } else if (Object.hasOwn(HANDLERS, message.t)) {
          HANDLERS[message.t](conn, message);
        } else {
          failure(conn, undefined, 'unknown-message', `Unknown message "${message.t.slice(0, 30)}".`);
        }
      }).catch(() => {});
      return undefined;
    });
    ws.on('close', () => {
      cancel(conn.helloTimer);
      leave(conn);
    });
    ws.on('error', () => {});
    watchSession(ws, principal);
  }

  /** Signing out, or "log out all devices", also ends the connection. */
  function watchSession(ws, principal) {
    if (!principal?.token) return;
    const check = () => {
      if (ws.readyState !== ws.OPEN) return;
      let alive = false;
      try {
        alive = Boolean(store.session(principal.token)) && Boolean(policy.guard(principal.account.serverUrl));
      } catch {
        alive = false;
      }
      if (alive) timer = later(recheckMs, check);
      else ws.close(CLOSE.unauthorized, 'Signed out.');
    };
    let timer = later(recheckMs, check);
    ws.on('close', () => cancel(timer));
  }

  /** Call with the HTTP server; handles `GET /relay` upgrades. */
  function attach(server) {
    server.on('upgrade', (req, socket, head) => {
      const refuse = (status, text) => {
        socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
      };
      let url;
      try {
        url = new URL(req.url, 'http://relay');
      } catch {
        return refuse('400 Bad Request', 'Bad request.');
      }
      if (url.pathname !== RELAY_PATH) return refuse('404 Not Found', 'No such endpoint.');

      const host = String(req.headers.host ?? '');
      const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
      if (!isSecure(req) && !isLoopbackName(hostname) && !isLoopbackName(`[${hostname}]`)) {
        return refuse('403 Forbidden', 'Crossplay needs HTTPS when it is not on this machine.');
      }
      // A page on another site must not be able to use someone's cookie here.
      const { origin } = req.headers;
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = '';
        }
        if (originHost !== host) return refuse('403 Forbidden', 'Cross-site connections are not allowed.');
      }
      const principal = fromCookie(req);
      return wss.handleUpgrade(req, socket, head, (ws) => connect(ws, req, principal));
    });
  }

  return {
    attach,
    rooms,
    close() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
