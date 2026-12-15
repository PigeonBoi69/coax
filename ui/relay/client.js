// The browser's end of the relay connection: connects, says hello, keeps the
// connection alive and brings it back after sleep or a lost network.
//
// It knows nothing about players. Crossplay (crossplay.js) listens to the
// messages it emits and decides what they mean.

import { Emitter } from '../lib/emitter.js';
import { CLOSE, PROTOCOL_VERSION, RELAY_PATH } from './protocol.js';

const BACKOFF = [1000, 2000, 4000, 8000, 15_000, 30_000];
const PING_EVERY = 25_000;
const PONG_WITHIN = 8000;
const WELCOME_WITHIN = 12_000;

/**
 * Status:
 *   idle         not started
 *   connecting   opening the socket or waiting for the welcome
 *   online       joined; devices can be seen
 *   waiting      lost it; will try again
 *   refused      the relay did not accept this login; will not try again by itself
 *   unconfigured desktop only: no relay address has been entered
 *   replaced     another window with the same device id took over
 */
export class RelayClient extends Emitter {
  status = 'idle';
  message = '';
  /** Relay time minus this device's time, in milliseconds. */
  clockOffset = 0;

  #socket = null;
  #wanted = false;
  #attempt = 0;
  #timers = {};
  #pingSentAt = 0;
  #bestRtt = Infinity;

  /**
   * @param {object} options
   * @param {() => object} options.device       {id, name, type, canPlay}
   * @param {string} [options.url]
   * @param {(url: string) => WebSocket} [options.open]
   * @param {object} [options.clock]            setTimeout/clearTimeout/now, for tests
   */
  constructor({
    device, url, open = (target) => new WebSocket(target),
    clock = { setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a), now: () => Date.now() },
  }) {
    super();
    this.device = device;
    this.url = url ?? RelayClient.sameOriginUrl();
    this.open = open;
    this.clock = clock;
  }

  static sameOriginUrl(location = globalThis.location) {
    return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${RELAY_PATH}`;
  }

  get online() {
    return this.status === 'online';
  }

  start() {
    if (this.#wanted) return;
    this.#wanted = true;
    this.#connect();
  }

  stop() {
    this.#wanted = false;
    this.#clearTimers();
    this.#drop();
    this.#set('idle');
  }

  /** Try now, if it is not already working. For the Reconnect button and for waking up. */
  retry() {
    if (!this.#wanted) this.#wanted = true;
    if (this.status === 'online') {
      this.#probe();
      return;
    }
    if (this.status === 'connecting') return;
    this.#attempt = 0;
    this.#connect();
  }

  /** Sends a message if joined. Returns whether it went out. */
  send(message) {
    if (this.status !== 'online' || this.#socket?.readyState !== 1) return false;
    this.#socket.send(JSON.stringify(message));
    return true;
  }

  /** Call when the page becomes visible again or the network returns. */
  wake() {
    if (!this.#wanted) return;
    if (this.status === 'online') this.#probe();
    else if (this.status === 'waiting') this.retry();
  }

  #set(status, message = '') {
    if (this.status === status && this.message === message) return;
    this.status = status;
    this.message = message;
    this.emit('status', status);
  }

  #later(name, ms, fn) {
    this.clock.clearTimeout(this.#timers[name]);
    this.#timers[name] = this.clock.setTimeout(fn, ms);
  }

  #clearTimers() {
    for (const timer of Object.values(this.#timers)) this.clock.clearTimeout(timer);
    this.#timers = {};
  }

  #connect() {
    this.#drop();
    this.#set('connecting');
    let socket;
    try {
      socket = this.open(this.url);
    } catch {
      this.#lost('Could not open the connection.');
      return;
    }
    this.#socket = socket;
    this.#later('welcome', WELCOME_WITHIN, () => this.#lost('The relay did not answer.'));

    socket.onopen = () => {
      if (this.#socket !== socket) return;
      socket.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, device: this.device() }));
    };
    socket.onmessage = (event) => {
      if (this.#socket !== socket) return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!message || typeof message.t !== 'string') return;
      this.#handle(message);
    };
    socket.onclose = (event) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#clearTimers();
      this.#closed(event.code, event.reason);
    };
    socket.onerror = () => {};
  }

  #handle(message) {
    if (message.t === 'welcome') {
      this.#attempt = 0;
      this.#bestRtt = Infinity;
      this.clockOffset = Number(message.now) - this.clock.now();
      this.clock.clearTimeout(this.#timers.welcome);
      this.#set('online');
      this.#heartbeat();
    } else if (message.t === 'pong') {
      this.clock.clearTimeout(this.#timers.pong);
      const rtt = this.clock.now() - this.#pingSentAt;
      // The quickest round trip is the one whose midpoint is most trustworthy.
      if (Number.isFinite(Number(message.now)) && rtt <= this.#bestRtt) {
        this.#bestRtt = rtt;
        this.clockOffset = Number(message.now) - (this.#pingSentAt + rtt / 2);
      }
      return;
    }
    this.emit(message.t, message);
    this.emit('message', message);
  }

  #heartbeat() {
    this.#later('ping', PING_EVERY, () => {
      this.#probe();
      this.#heartbeat();
    });
  }

  /** A connection can look open after sleep and be dead; ask it. */
  #probe() {
    if (this.#socket?.readyState !== 1) return;
    this.#pingSentAt = this.clock.now();
    this.#socket.send(JSON.stringify({ t: 'ping' }));
    this.#later('pong', PONG_WITHIN, () => this.#lost('Connection lost.'));
  }

  #drop() {
    const socket = this.#socket;
    this.#socket = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  }

  #lost(reason) {
    this.#drop();
    this.#clearTimers();
    this.#schedule(reason);
  }

  #closed(code, reason) {
    const why = reason || '';
    if (code === CLOSE.unauthorized) {
      this.#set('refused', why || 'The relay did not accept this login.');
    } else if (code === CLOSE.protocol && /Settings/.test(why)) {
      this.#set('unconfigured', why);
    } else if (code === CLOSE.replaced) {
      this.#set('replaced', 'Crossplay moved to another window.');
    } else if (code === CLOSE.insecure) {
      this.#set('refused', 'Crossplay needs HTTPS.');
    } else {
      this.#schedule(code === CLOSE.rate ? 'Slowing down.' : why || 'Connection lost.', code === CLOSE.rate ? 30_000 : undefined);
      return;
    }
    this.emit('closed', { code, reason: why });
  }

  #schedule(reason, minimum = 0) {
    if (!this.#wanted) return;
    this.#set('waiting', reason);
    const base = BACKOFF[Math.min(this.#attempt, BACKOFF.length - 1)];
    this.#attempt += 1;
    // A little spread, so many devices do not all knock at once after an outage.
    const delay = Math.max(minimum, base * (0.8 + Math.random() * 0.4));
    this.#later('retry', delay, () => {
      if (this.#wanted && this.status === 'waiting') this.#connect();
    });
  }
}

/** Where the connection is, in words a person would use. */
export function statusText(client) {
  switch (client.status) {
    case 'online': return 'Connected';
    case 'connecting': return 'Connecting…';
    case 'waiting': return client.message ? `Reconnecting. ${client.message}` : 'Reconnecting…';
    case 'refused': return client.message || 'The relay did not accept this login.';
    case 'unconfigured': return 'Enter the relay address to use crossplay.';
    case 'replaced': return client.message;
    default: return 'Off';
  }
}
