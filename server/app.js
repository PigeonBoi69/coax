import express from 'express';
import { fileURLToPath } from 'node:url';
import { AddressError, classifyAddress, createAddressPolicy, parseServerUrl } from '../core/address-policy.js';
import { VERSION } from '../core/app-info.js';
import { discover, Navidrome, SubsonicError, tokenFromPassword, UpstreamError } from '../core/subsonic.js';
import { pinnedIds, sanitizePins } from '../ui/playlists/pins.js';
import { sanitizeSettings } from '../ui/settings/schema.js';
import {
  clearSessionCookie, HttpError, readCookie, SESSION_COOKIE, sendJson, setSessionCookie,
} from './http-utils.js';
import { createDownloads } from './downloads.js';
import { AUDIO_TYPES, createGate, DOWNLOAD_TYPES, IMAGE_TYPES, relay } from './media.js';
import { offlineLibrary } from './offline-library.js';
import { createLoginLimiter } from './rate-limit.js';
import { audioType, openStation } from './radio.js';
import { createParty, lanAddress, PARTY_HOURS } from './party.js';
import { createRelay } from './relay.js';
import { createVault } from './secrets.js';
import { requireAppRequest, requireHttps, securityHeaders } from './security.js';
import { openStore } from './store.js';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));

// Everything the interface may ask Navidrome for. Anything else, including all
// administration endpoints, is not reachable through Coax.
const READS = new Set([
  'getAlbum', 'getAlbumList2', 'getArtist', 'getArtists', 'getGenres', 'getInternetRadioStations', 'getLyricsBySongId', 'getPlayQueue', 'getPlayQueueByIndex',
  'getPlaylist', 'getPlaylists', 'getRandomSongs', 'getScanStatus', 'getSimilarSongs', 'getSong', 'getSongsByGenre', 'getStarred2', 'search3',
]);
const WRITES = new Set([
  'createPlaylist', 'deletePlaylist', 'reportPlayback', 'savePlayQueue', 'savePlayQueueByIndex', 'scrobble', 'setRating',
  'star', 'unstar', 'updatePlaylist',
]);

// Set by the backend for every request, so a client cannot supply them.
const RESERVED = new Set(['u', 'p', 't', 's', 'apiKey', 'c', 'v', 'f', 'callback']);

const cleanParams = (input) => Object.fromEntries(
  Object.entries(input ?? {}).filter(([key]) => !RESERVED.has(key)),
);

const SIGN_IN_AGAIN = 'Navidrome no longer accepts your sign-in. Please log in again.';

export function createApp(config, { now = Date.now } = {}) {
  const policy = createAddressPolicy({
    lockedUrl: config.navidromeUrl, allowed: config.allowedServers, allowLocal: config.allowLocal,
  });
  // Radio stations are anyone's servers: no address is vouched for, so only public ones
  // work (and private ones where the operator allows them, as on the desktop).
  const radioPolicy = createAddressPolicy({ allowLocal: config.allowLocal });
  const vault = createVault(config);
  const store = openStore({ dataDir: config.dataDir, vault, sessionDays: config.sessionDays, now });
  const limiter = createLoginLimiter({ now });
  // Crossplay. A desktop app passes its connection on to a relay the person
  // named; the web app's container is the relay.
  const crossplayRelay = createRelay({
    policy,
    store,
    limiter,
    trustProxy: config.trustProxy,
    now,
    bridge: config.relayBridge ? (account) => store.getData(account.accountId, 'settings')?.crossplay?.url : null,
  });

  // Party mode: guests add songs through the host's own account, and nothing else.
  const party = createParty({
    now,
    clientFor(accountId) {
      const account = store.account(accountId);
      return account?.auth ? clientFor(account) : null;
    },
  });
  let partyLan = null; // desktop only: a second listener so phones on the network can reach the guest page

  // Navidrome rejects bursts of artwork requests, so queue them per server.
  const artGate = createGate(4);

  const clientFor = (session) => new Navidrome({
    baseUrl: session.serverUrl,
    auth: session.auth,
    extensions: session.serverInfo.extensions,
    policy,
  });

  // Managed downloads and offline listening belong to the desktop app. The web
  // app only hands files to the browser.
  const downloads = config.downloads
    ? createDownloads({
      dataDir: config.dataDir, directory: config.downloads.directory, store, clientFor, now,
      retryScale: config.downloads.retryScale, limitScale: config.downloads.limitScale,
    })
    : null;
  const offline = (req) => Boolean(downloads) && req.get('x-coax-offline') === '1';
  const SYNC_EVERY = 30 * 60_000;
  let lastSync = 0;
  let background = null;
  if (downloads && config.downloads.background !== false) {
    // Send plays made offline, and keep pinned playlists up to date.
    const tick = async () => {
      const due = now() - lastSync > SYNC_EVERY;
      for (const account of store.activeAccounts()) {
        try {
          if (downloads.pendingPlays(account)) await downloads.flushPlays(account);
          if (due) await downloads.syncPinned(account, pinnedIds(sanitizePins(store.getData(account.accountId, 'pins') ?? [])));
        } catch {
          // The server may be unreachable; the next round tries again.
        }
      }
      if (due) lastSync = now();
    };
    background = setInterval(tick, 60_000);
    background.unref();
    setTimeout(tick, 15_000).unref();
  }

  function requireSession(req, res, next) {
    const token = readCookie(req, SESSION_COOKIE);
    const session = store.session(token);
    if (!session) throw new HttpError(401, 'Please log in.', { code: 'signed-out' });
    // The operator may have locked the server, or tightened the list, since this
    // login. That has to read as signed out, or the app cannot offer the form.
    try {
      policy.guard(session.serverUrl);
    } catch {
      throw new HttpError(401, 'This app now uses a different server. Please log in again.', { code: 'signed-out' });
    }
    req.account = session;
    req.sessionToken = token;
    next();
  }

  /** For routes that talk to Navidrome: never retry a credential it has refused. */
  function requireCredential(req, res, next) {
    if (!req.account.auth) throw new HttpError(401, SIGN_IN_AGAIN, { code: 'signed-out' });
    req.navidrome = clientFor(req.account);
    next();
  }

  // Which quality settings apply depends on where the listener is. Behind a
  // reverse proxy this needs TRUST_PROXY, or everyone looks local.
  const networkOf = (req) => (classifyAddress(req.ip ?? '') === 'public' ? 'remote' : 'lan');

  const describe = (session, req) => ({
    accountId: session.accountId,
    network: networkOf(req),
    username: session.username,
    server: {
      url: session.serverUrl,
      type: session.serverInfo.type,
      version: session.serverInfo.serverVersion,
      extensions: session.serverInfo.extensions,
    },
    roles: session.serverInfo.roles,
  });

  const api = express.Router();
  api.use(requireAppRequest);
  // A long playlist is a long list of ids; nothing else needs much room.
  api.use('/rest', express.json({ limit: '2mb' }));
  api.use(express.json({ limit: '64kb' }));

  api.get('/health', (req, res) => {
    res.status(store.healthy() ? 200 : 503).json({ ok: true });
  });

  api.get('/config', (req, res) => {
    res.set('cache-control', 'no-store').json({
      version: VERSION, serverLocked: Boolean(policy.locked), offline: Boolean(downloads),
    });
  });

  api.post('/login', async (req, res) => {
    const { server, username = '', password = '', apiKey = '' } = req.body ?? {};
    if (![server ?? '', username, password, apiKey].every((value) => typeof value === 'string')) {
      throw new HttpError(400, 'The login form was not filled in correctly.');
    }
    const name = username.trim();
    const key = apiKey.trim();
    if (!key && (!name || !password)) throw new HttpError(400, 'Enter your username and password, or an API key.');

    const serverUrl = parseServerUrl(policy.locked || server);
    const limitKey = `${serverUrl}\n${key ? 'api-key' : name.toLowerCase()}`;
    const wait = limiter.retryAfter(req.ip, limitKey);
    if (wait) {
      throw new HttpError(429, `Too many failed attempts. Try again in ${wait} seconds.`, { retryAfter: wait });
    }

    const found = await discover(serverUrl, policy);
    if (key && !found.extensions.apiKeyAuthentication) {
      throw new HttpError(400, 'This Navidrome server does not accept API keys. Use your password.');
    }

    const auth = key ? { apiKey: key } : { username: name, ...tokenFromPassword(password) };
    const navidrome = new Navidrome({ baseUrl: found.baseUrl, auth, extensions: found.extensions, policy });
    let account = name;
    try {
      if (key) account = (await navidrome.call('tokenInfo')).tokenInfo.username;
      else await navidrome.call('ping');
    } catch (error) {
      if (error instanceof SubsonicError && error.isAuthFailure) {
        limiter.fail(req.ip, limitKey);
        throw new HttpError(401, key
          ? 'Navidrome did not accept that API key.'
          : 'Wrong username or password.', { code: 'bad-credentials' });
      }
      throw error;
    }
    limiter.succeed(req.ip, limitKey);

    const user = await navidrome.call('getUser', { username: account }).then((body) => body.user, () => ({}));

    // End this browser's old session before saving: doing it afterwards would
    // find the account with no sessions and erase the credential just stored.
    const previous = readCookie(req, SESSION_COOKIE);
    if (previous) store.endSession(previous);
    const accountId = store.saveAccount({
      serverUrl: found.baseUrl,
      username: account,
      auth,
      serverInfo: {
        type: found.type,
        serverVersion: found.serverVersion,
        extensions: found.extensions,
        roles: {
          download: Boolean(user.downloadRole),
          share: Boolean(user.shareRole),
          admin: Boolean(user.adminRole),
        },
      },
    });

    const token = store.createSession(accountId);
    setSessionCookie(req, res, token, config.sessionDays);
    res.json(describe(store.session(token), req));
  });

  api.get('/session', requireSession, (req, res) => {
    if (!req.account.auth) throw new HttpError(401, SIGN_IN_AGAIN, { code: 'signed-out' });
    res.set('cache-control', 'no-store').json(describe(req.account, req));
  });

  const signOut = (req, res) => {
    clearSessionCookie(req, res);
    // Drop cached artwork so the next person at this browser does not see it.
    res.set('clear-site-data', '"cache"');
    res.status(204).end();
  };

  api.post('/logout', requireSession, (req, res) => {
    store.endSession(req.sessionToken);
    signOut(req, res);
  });

  api.post('/logout-all', requireSession, (req, res) => {
    store.endAllSessions(req.account.accountId);
    signOut(req, res);
  });

  // Offline, the same questions are answered from downloaded music.
  const unlessOffline = (req, res, next) => (offline(req) ? next() : requireCredential(req, res, next));

  api.get('/rest/:endpoint', requireSession, unlessOffline, async (req, res) => {
    const { endpoint } = req.params;
    if (!READS.has(endpoint)) throw new HttpError(404, 'Unknown request.');
    if (offline(req)) {
      const library = offlineLibrary({ ...downloads.library(req.account), username: req.account.username });
      if (!library.knows(endpoint)) throw new HttpError(409, 'That needs a connection to your server.', { code: 'offline' });
      const local = library.handle(endpoint, cleanParams(req.query));
      if (local.total !== undefined) res.set('x-total-count', local.total);
      return sendJson(req, res, local.body);
    }
    const { body, total } = await req.navidrome.callWithTotal(endpoint, cleanParams(req.query));
    if (total !== undefined) res.set('x-total-count', total);
    await sendJson(req, res, body);
  });

  api.post('/rest/:endpoint', requireSession, unlessOffline, async (req, res) => {
    const { endpoint } = req.params;
    if (!WRITES.has(endpoint)) throw new HttpError(404, 'Unknown request.');
    if (offline(req)) {
      const params = cleanParams(req.body);
      // A finished play is kept, with the time it happened, and sent later.
      if (endpoint === 'scrobble' && params.submission === true) {
        downloads.addPlay(req.account, { id: params.id, time: Number(params.time) });
      } else if (endpoint !== 'scrobble' && endpoint !== 'reportPlayback') {
        throw new HttpError(409, 'That needs a connection to your server.', { code: 'offline' });
      }
      return res.status(202).json({});
    }
    await sendJson(req, res, await req.navidrome.call(endpoint, cleanParams(req.body)));
  });

  api.get('/stream/:id', requireSession, requireCredential, async (req, res) => {
    const { format, maxBitRate, timeOffset } = req.query;
    await relay(req, res, req.navidrome, 'stream', { id: req.params.id, format, maxBitRate, timeOffset }, {
      types: AUDIO_TYPES,
      cacheControl: 'private, no-store',
    });
  });

  api.post('/transcode/decision', requireSession, requireCredential, async (req, res) => {
    const { id, client } = req.body ?? {};
    if (typeof id !== 'string' || !id || typeof client !== 'object') {
      throw new HttpError(400, 'Which track, and what can play it?');
    }
    const body = await req.navidrome.callJson('getTranscodeDecision', { mediaId: id, mediaType: 'song' }, client);
    await sendJson(req, res, body.transcodeDecision ?? {});
  });

  api.get('/transcode/stream/:id', requireSession, requireCredential, async (req, res) => {
    const { transcodeParams, offset } = req.query;
    await relay(req, res, req.navidrome, 'getTranscodeStream', {
      mediaId: req.params.id, mediaType: 'song', transcodeParams, offset,
    }, { types: AUDIO_TYPES, cacheControl: 'private, no-store' });
  });

  // Saves a file in the browser: a song as it is, or an album, artist or
  // playlist as a zip. The server decides who may download.
  api.get('/download/:id', requireSession, requireCredential, async (req, res) => {
    if (!req.account.serverInfo.roles?.download) {
      throw new HttpError(403, 'This Navidrome server has downloads turned off. Ask whoever runs it to turn on downloads (ND_ENABLEDOWNLOADS).', { code: 'downloads-disabled' });
    }
    await relay(req, res, req.navidrome, 'download', { id: req.params.id }, {
      types: DOWNLOAD_TYPES, cacheControl: 'private, no-store', attachment: true,
    });
  });

  if (downloads) {
    api.get('/downloads', requireSession, (req, res) => {
      res.set('cache-control', 'no-store').json(downloads.list(req.account));
    });

    api.post('/downloads', requireSession, async (req, res) => {
      const { kind, id } = req.body ?? {};
      res.status(202).json(await downloads.enqueue(req.account, { kind, id }));
    });

    api.post('/downloads/pause', requireSession, (req, res) => {
      downloads.setPaused(req.body?.paused === true);
      res.json({ paused: req.body?.paused === true });
    });

    api.post('/downloads/retry', requireSession, (req, res) => {
      downloads.retry(req.account, typeof req.body?.id === 'string' ? req.body.id : undefined);
      res.status(204).end();
    });

    api.delete('/downloads', requireSession, (req, res) => {
      downloads.removeAll(req.account);
      res.status(204).end();
    });

    api.delete('/downloads/:kind/:id', requireSession, (req, res) => {
      downloads.remove(req.account, { kind: req.params.kind, id: req.params.id });
      res.status(204).end();
    });

    // Is the server there? Also says how many plays are waiting to be sent.
    api.get('/offline/status', requireSession, requireCredential, async (req, res) => {
      let reachable = true;
      try {
        // A network that has gone quiet should not leave the app waiting.
        const gave = new Promise((resolve, reject) => {
          setTimeout(() => reject(new UpstreamError('The server took too long to answer.')), 6000).unref();
        });
        await Promise.race([req.navidrome.call('ping'), gave]);
      } catch (error) {
        if (error instanceof UpstreamError || error instanceof AddressError) reachable = false;
        else if (!(error instanceof SubsonicError)) throw error;
      }
      res.set('cache-control', 'no-store').json({ reachable, pending: downloads.pendingPlays(req.account) });
    });

    api.post('/offline/flush', requireSession, requireCredential, async (req, res) => {
      res.json(await downloads.flushPlays(req.account));
    });

    api.get('/offline/stream/:id', requireSession, (req, res) => {
      const file = downloads.fileFor(req.account, req.params.id);
      if (!file) throw new HttpError(404, 'That track is not downloaded.');
      res.set({ 'cache-control': 'private, no-store', 'content-security-policy': "sandbox; default-src 'none'" });
      res.sendFile(file.path, { dotfiles: 'allow' }, (error) => {
        if (error && !res.headersSent) res.status(404).end();
      });
    });

    api.get('/offline/art/:id', requireSession, (req, res) => {
      const path = downloads.artFor(req.account, req.params.id);
      if (!path) throw new HttpError(404, 'No saved artwork.');
      res.set({ 'cache-control': 'private, max-age=3600', 'content-type': 'image/jpeg' });
      res.sendFile(path, { dotfiles: 'allow' });
    });
  }

  api.get('/settings', requireSession, (req, res) => {
    res.set('cache-control', 'no-store').json({ settings: store.getData(req.account.accountId, 'settings') });
  });

  api.put('/settings', requireSession, (req, res) => {
    const settings = sanitizeSettings(req.body?.settings);
    store.setData(req.account.accountId, 'settings', settings);
    res.json({ settings });
  });

  api.get('/pins', requireSession, (req, res) => {
    res.set('cache-control', 'no-store').json({ pins: store.getData(req.account.accountId, 'pins') ?? [] });
  });

  api.put('/pins', requireSession, (req, res) => {
    const pins = sanitizePins(req.body?.pins);
    store.setData(req.account.accountId, 'pins', pins);
    res.json({ pins });
  });

  // Internet radio: the station comes from the person's own Navidrome, never from the request.
  api.get('/radio/:id', requireSession, requireCredential, async (req, res) => {
    const body = await req.navidrome.call('getInternetRadioStations');
    const station = (body.internetRadioStations?.internetRadioStation ?? []).find((entry) => entry.id === req.params.id);
    if (!station) throw new HttpError(404, 'That station is not on your server.');

    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const upstream = await openStation(station.streamUrl, radioPolicy, { signal: controller.signal }).catch((error) => {
      if (controller.signal.aborted) return null;
      throw new HttpError(502, error.message || 'The station could not be reached.');
    });
    if (!upstream) return;
    if (upstream.statusCode !== 200) {
      upstream.resume();
      throw new HttpError(502, `The station answered with HTTP ${upstream.statusCode}.`);
    }
    res.set({ 'content-type': audioType(upstream.headers['content-type']), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    upstream.on('error', () => res.destroy());
    upstream.pipe(res);
  });

  api.get('/art/:id', requireSession, requireCredential, async (req, res) => {
    const size = Math.min(Math.max(Number.parseInt(req.query.size, 10) || 300, 32), 1200);
    const leave = await artGate(req.account.serverUrl);
    try {
      if (res.closed) return;
      await relay(req, res, req.navidrome, 'getCoverArt', { id: req.params.id, size, square: true }, {
        types: IMAGE_TYPES,
        cacheControl: 'private, max-age=604800',
      });
    } finally {
      leave();
    }
  });

  // The host's side of party mode. Guests use /party/<token>, below.
  const partyOrigin = () => {
    if (partyLan?.port) {
      const address = lanAddress();
      return address ? `http://${address}:${partyLan.port}` : null;
    }
    return config.publicUrl || null;
  };
  const partyReply = (req, status) => ({
    ...status,
    origin: partyOrigin(),
    // On the desktop a guest link needs a listener other devices can reach.
    needsLan: Boolean(config.party?.lan) && !lanAddress(),
    hours: PARTY_HOURS,
  });
  api.get('/party', requireSession, (req, res) => {
    res.json(partyReply(req, party.host.status(req.account.accountId)));
  });
  api.post('/party', requireSession, async (req, res) => {
    if (config.party?.lan) {
      if (!lanAddress()) throw new HttpError(409, 'This computer is not on a network, so nobody could join. Connect to Wi-Fi first.');
      partyLan ??= await config.party.lan(party.guest, party);
    }
    res.status(201).json(partyReply(req, party.host.start(req.account.accountId, req.body ?? {})));
  });
  api.delete('/party', requireSession, (req, res) => {
    party.host.stop(req.account.accountId);
    if (partyLan && !party.size()) {
      partyLan.close();
      partyLan = null;
    }
    res.json(partyReply(req, { active: false }));
  });
  api.post('/party/requests', requireSession, (req, res) => {
    res.json(party.host.collect(req.account.accountId));
  });

  api.use((req, res, next) => next(new HttpError(404, 'Unknown request.')));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders);
  // The container's own health check speaks plain HTTP to localhost.
  app.use(requireHttps);
  app.use('/api', api);
  app.use('/party', party.guest);
  app.use(express.static(UI_DIR, {
    setHeaders(res, path) {
      res.setHeader('cache-control', path.endsWith('.woff2') ? 'public, max-age=31536000' : 'no-cache');
    },
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    let status = error.status ?? 500;
    let code = error.code ?? 'error';
    let { message, retryAfter } = error;

    if (error instanceof SubsonicError) {
      if (error.isAuthFailure && req.account) {
        store.rejectCredential(req.account.accountId);
        [status, code, message] = [401, 'signed-out', SIGN_IN_AGAIN];
      } else {
        status = error.code === 50 ? 403 : error.code === 70 ? 404 : 502;
        code = `subsonic-${error.code}`;
      }
    } else if (error instanceof UpstreamError) {
      status = error.status === 429 || error.status === 410 ? error.status : 502;
      code = 'upstream';
    } else if (error instanceof AddressError) {
      [status, code] = [400, 'address'];
    } else if (!(error instanceof HttpError) && status >= 500) {
      // Never put request URLs in the log: they carry credentials.
      console.error(`${req.method} ${req.path}: ${error.stack ?? error}`);
      message = 'Something went wrong in Coax. The server log has the details.';
    }

    if (res.headersSent) return res.destroy();
    if (retryAfter) res.set('retry-after', String(retryAfter));
    return res.status(status).json({ error: { code, message } });
  });

  return {
    app,
    store,
    downloads,
    /** Lets the HTTP server carry the crossplay WebSocket. Call with what `listen` returned. */
    party,
    attach: crossplayRelay.attach,
    relay: crossplayRelay,
    close() {
      clearInterval(background);
      partyLan?.close();
      crossplayRelay.close();
      downloads?.close();
      store.close();
    },
  };
}
