// Party mode. A person starts a party from their own signed-in app and gets a
// link and QR code. Anyone who opens it can search for songs and ask for them
// to be added to the queue, and that is all: guests never see playlists,
// settings, devices or anything else, and never get a Coax login.
//
// The link's token is the whole credential, so it is long and random. It only
// opens the guest routes below, which do three things: search songs, show
// small cover art, and add a request. The host's own app collects requests
// and adds them to its queue; nothing a guest sends goes to Navidrome except
// a search, a lookup of the song they picked, and artwork.

import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { classifyAddress } from '../core/address-policy.js';
import { HttpError } from './http-utils.js';
import { IMAGE_TYPES, relay } from './media.js';

const GUEST_DIR = fileURLToPath(new URL('../ui/party-guest/', import.meta.url));
export const PARTY_HOURS = [1, 2, 4, 8, 12];
const MAX_REQUESTS = 200;     // remembered per party
const PENDING_LIMIT = 50;     // waiting for the host's app to collect them
const NAME_LIMIT = 24;

const ID = /^[\w.:-]{1,80}$/;

/** A sliding-window counter: allowed(key) is true until `limit` hits in `windowMs`. */
function createWindow(limit, windowMs, now) {
  const hits = new Map();
  return (key) => {
    const cutoff = now() - windowMs;
    const recent = (hits.get(key) ?? []).filter((time) => time > cutoff);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now());
    hits.set(key, recent);
    if (hits.size > 5000) hits.clear();
    return true;
  };
}

/** The first address other devices on this network could reach, or null. */
export function lanAddress(interfaces = networkInterfaces()) {
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && classifyAddress(entry.address) === 'local') return entry.address;
    }
  }
  return null;
}

const clean = (text, limit) => String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit);

/**
 * @param {object} options
 * @param {(accountId: string) => object | null} options.clientFor  a Navidrome client for an account, or null
 * @param {() => number} [options.now]
 */
export function createParty({ clientFor, now = Date.now }) {
  const byToken = new Map();
  const byAccount = new Map();
  const searchAllowed = createWindow(40, 60_000, now);
  const addAllowed = createWindow(8, 60_000, now);
  const artAllowed = createWindow(300, 60_000, now);

  function find(token) {
    const party = byToken.get(String(token));
    if (!party) return null;
    if (party.expires <= now()) {
      end(party.accountId);
      return null;
    }
    return party;
  }

  function end(accountId) {
    const party = byAccount.get(accountId);
    if (!party) return false;
    byAccount.delete(accountId);
    byToken.delete(party.token);
    return true;
  }

  // ---- The host's side: always behind a signed-in session. ----

  const publicView = (party) => (party ? {
    active: true,
    token: party.token,
    name: party.name,
    lanOnly: party.lanOnly,
    expires: party.expires,
    added: party.sequence,
  } : { active: false });

  const host = {
    status: (accountId) => publicView(find(byAccount.get(accountId)?.token)),

    start(accountId, { name, lanOnly = true, hours = 4 } = {}) {
      end(accountId);
      const party = {
        token: randomBytes(18).toString('base64url'),
        accountId,
        name: clean(name, 40) || 'Party',
        lanOnly: lanOnly !== false,
        expires: now() + (PARTY_HOURS.includes(hours) ? hours : 4) * 3_600_000,
        requests: [],
        sequence: 0,
      };
      byToken.set(party.token, party);
      byAccount.set(accountId, party);
      return publicView(party);
    },

    stop: end,

    /**
     * The requests nobody has collected yet, oldest first. Whoever asks gets them
     * once: the host's app adds them to its queue, and a second window of the
     * same account does not add them again.
     */
    collect(accountId) {
      const party = find(byAccount.get(accountId)?.token);
      if (!party) return { active: false, requests: [] };
      const waiting = party.requests.filter((request) => !request.taken);
      for (const request of waiting) request.taken = true;
      return { active: true, requests: waiting.map(({ id, by, title, artist }) => ({ id, by, title, artist })) };
    },
  };

  // ---- The guests' side: the token in the path is the only credential. ----

  const guest = express.Router();

  function resolve(req, res, next) {
    const party = find(req.params.token);
    // The same answer for "never existed" and "ended", so tokens cannot be probed.
    if (!party) throw new HttpError(404, 'This party has ended, or the link is not right.', { code: 'no-party' });
    if (party.lanOnly && classifyAddress(req.ip ?? '') === 'public') {
      throw new HttpError(403, 'This party is for people on the same network. Join its Wi-Fi and try again.', { code: 'not-local' });
    }
    req.party = party;
    next();
  }

  function sameApp(req, res, next) {
    if (req.get('x-coax') === '1') return next();
    throw new HttpError(403, 'This request did not come from the party page.');
  }

  const songOf = (song) => ({
    id: String(song.id),
    title: clean(song.title, 200),
    artist: clean(song.artist, 200),
    album: clean(song.album, 200),
    coverArt: song.coverArt && ID.test(String(song.coverArt)) ? String(song.coverArt) : null,
  });

  guest.use(express.static(GUEST_DIR, { index: false }));
  guest.get('/:token', resolve, (req, res) => {
    res.set({
      'cache-control': 'no-store',
      // The page needs nothing but its own files.
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.sendFile('index.html', { root: GUEST_DIR });
  });

  guest.get('/:token/api/state', resolve, (req, res) => {
    res.json({ name: req.party.name, expires: req.party.expires });
  });

  guest.get('/:token/api/search', resolve, async (req, res) => {
    if (!searchAllowed(`${req.ip}`)) throw new HttpError(429, 'Slow down a little.', { retryAfter: 10 });
    const query = clean(req.query.q, 100);
    if (query.length < 2) return res.json({ songs: [] });
    const client = clientFor(req.party.accountId);
    if (!client) throw new HttpError(503, 'The host’s music server is not available right now.');
    const body = await client.call('search3', { query, songCount: 20, artistCount: 0, albumCount: 0 });
    return res.json({ songs: (body.searchResult3?.song ?? []).map(songOf) });
  });

  guest.get('/:token/api/art/:id', resolve, async (req, res) => {
    if (!ID.test(req.params.id)) throw new HttpError(404, 'No such picture.');
    if (!artAllowed(`${req.ip}`)) throw new HttpError(429, 'Slow down a little.', { retryAfter: 10 });
    const client = clientFor(req.party.accountId);
    if (!client) throw new HttpError(503, 'The host’s music server is not available right now.');
    await relay(req, res, client, 'getCoverArt', { id: req.params.id, size: 120, square: true }, {
      types: IMAGE_TYPES, cacheControl: 'private, max-age=3600',
    });
  });

  guest.post('/:token/api/add', resolve, sameApp, express.json({ limit: '2kb' }), async (req, res) => {
    const { party } = req;
    const id = String(req.body?.id ?? '');
    if (!ID.test(id)) throw new HttpError(400, 'Pick a song from the list.');
    if (!addAllowed(`${req.ip}`)) throw new HttpError(429, 'You are adding songs quickly. Wait a moment.', { retryAfter: 15 });
    if (party.requests.filter((request) => !request.taken).length >= PENDING_LIMIT) {
      throw new HttpError(429, 'The queue is full of requests. Try again in a minute.', { retryAfter: 30 });
    }
    const client = clientFor(party.accountId);
    if (!client) throw new HttpError(503, 'The host’s music server is not available right now.');
    // Look the song up on the host's server: the guest's text is never queued as is.
    const body = await client.call('getSong', { id }).catch(() => null);
    const song = body?.song;
    if (!song?.id) throw new HttpError(404, 'That song is not in the library.');

    party.sequence += 1;
    const request = { seq: party.sequence, taken: false, id: String(song.id), by: clean(req.body?.name, NAME_LIMIT), title: clean(song.title, 200), artist: clean(song.artist, 200), at: now() };
    party.requests.push(request);
    if (party.requests.length > MAX_REQUESTS) party.requests.splice(0, party.requests.length - MAX_REQUESTS);
    res.status(201).json({ added: { title: request.title, artist: request.artist } });
  });

  guest.use((req, res, next) => next(new HttpError(404, 'Not found.')));

  return { host, guest, find, lanAddress, size: () => byToken.size };
}

/**
 * Desktop: a second listener, on the local network, that serves only the guest
 * routes. The app itself stays on loopback. Returns {port, close}.
 */
export async function listenOnLan(guest, { host = '0.0.0.0' } = {}) {
  const lan = express();
  lan.disable('x-powered-by');
  lan.use((req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin' });
    next();
  });
  lan.use('/party', guest);
  // The guest routes are the whole surface: nothing else is here.
  lan.use((req, res) => res.status(404).type('text/plain').send('Not found.\n'));
  // eslint-disable-next-line no-unused-vars
  lan.use((error, req, res, next) => {
    const status = error instanceof HttpError ? error.status : 502;
    const message = error instanceof HttpError ? error.message : 'The music server could not be reached.';
    if (error.retryAfter) res.set('retry-after', String(error.retryAfter));
    if (!res.headersSent) res.status(status).json({ error: { code: error.code ?? 'error', message } });
  });
  const server = http.createServer(lan);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return {
    port: server.address().port,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
