// A stand-in for one running app: connects to a relay and keeps what it hears.

import http from 'node:http';
import { WebSocket } from 'ws';
import { createAddressPolicy, parseServerUrl } from '../core/address-policy.js';
import { createRelay } from '../server/relay.js';
import { createLoginLimiter } from '../server/rate-limit.js';

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A relay on its own port, with sessions the test hands out itself. */
export async function startRelay({ policy = createAddressPolicy({ allowLocal: true }), ...options } = {}) {
  const sessions = new Map();
  const store = { session: (token) => sessions.get(token) ?? null, getData: () => null };
  const relay = createRelay({ policy, store, limiter: createLoginLimiter(), ...options });
  const server = http.createServer((req, res) => res.writeHead(404).end());
  relay.attach(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    relay,
    sessions,
    port: server.address().port,
    /** Signs someone in and returns the cookie header their browser would send. */
    signIn(serverUrl, username, extra = {}) {
      const token = `token-${sessions.size + 1}`;
      sessions.set(token, { accountId: sessions.size + 1, serverUrl: parseServerUrl(serverUrl), username, auth: null, ...extra });
      return { cookie: `coax_session=${token}`, token };
    },
    async stop() {
      relay.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function device(port, {
  id, name = id, type = 'web', canPlay = true, cookie, auth, headers = {}, hello = true, v = 1,
} = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`, { headers: { ...(cookie ? { cookie } : {}), ...headers } });
  const inbox = [];
  const watchers = new Set();
  let failed = null;
  const closed = new Promise((resolve) => {
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  ws.on('message', (data) => {
    inbox.push(JSON.parse(data.toString()));
    for (const watcher of watchers) watcher();
  });
  ws.on('error', (error) => { failed = error; });
  const refused = new Promise((resolve) => ws.on('unexpected-response', (req, res) => {
    res.resume();
    resolve(res.statusCode);
  }));
  const opened = await Promise.race([
    new Promise((resolve) => ws.once('open', () => resolve(true))),
    refused,
    new Promise((resolve) => ws.once('error', () => resolve(false))),
  ]);
  if (opened !== true) return { refused: opened, failed, closed };

  const self = {
    ws,
    id,
    inbox,
    closed,
    send: (message) => ws.send(JSON.stringify(message)),
    sendRaw: (data) => ws.send(data),
    /** The next message matching, removed from the inbox. Rejects after a moment. */
    next(match, ms = 1500) {
      const test = typeof match === 'string' ? (m) => m.t === match : match;
      return new Promise((resolve, reject) => {
        const look = () => {
          const index = inbox.findIndex(test);
          if (index < 0) return false;
          resolve(inbox.splice(index, 1)[0]);
          watchers.delete(look);
          clearTimeout(timer);
          return true;
        };
        const timer = setTimeout(() => {
          watchers.delete(look);
          reject(new Error(`${id}: timed out waiting for ${typeof match === 'string' ? match : 'a message'}; had ${JSON.stringify(inbox.map((m) => m.t))}`));
        }, ms);
        if (!look()) watchers.add(look);
      });
    },
    /** Waits until everything sent so far has been handled, then lists what has arrived (not counting device lists). */
    async settle() {
      self.send({ t: 'ping' });
      await self.next('pong');
      return inbox.map((m) => m.t).filter((type) => type !== 'devices');
    },
    close: () => ws.close(),
  };
  if (hello) {
    self.send({ t: 'hello', v, device: { id, name, type, canPlay }, ...(auth ? { auth } : {}) });
  }
  return self;
}

/** Connects and waits for the welcome. */
export async function join(port, options) {
  const d = await device(port, options);
  d.welcome = await d.next('welcome');
  return d;
}

export const playing = (queue, extra = {}) => ({
  queue, index: 0, positionMs: 0, playing: true, volume: 1, muted: false, repeat: 'off', shuffle: false, ...extra,
});
