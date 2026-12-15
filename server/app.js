import express from 'express';
import { fileURLToPath } from 'node:url';
import { AddressError, classifyAddress, createAddressPolicy, parseServerUrl } from '../core/address-policy.js';
import { VERSION } from '../core/app-info.js';
import { discover, Navidrome, SubsonicError, tokenFromPassword, UpstreamError } from '../core/subsonic.js';
import { sanitizeSettings } from '../ui/settings/schema.js';
import {
  clearSessionCookie, HttpError, readCookie, SESSION_COOKIE, sendJson, setSessionCookie,
} from './http-utils.js';
import { AUDIO_TYPES, createGate, IMAGE_TYPES, relay } from './media.js';
import { createLoginLimiter } from './rate-limit.js';
import { createVault } from './secrets.js';
import { requireAppRequest, requireHttps, securityHeaders } from './security.js';
import { openStore } from './store.js';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));

// Everything the interface may ask Navidrome for. Anything else, including all
// administration endpoints, is not reachable through Coax.
const READS = new Set([
  'getAlbum', 'getAlbumList2', 'getArtist', 'getArtists', 'getGenres', 'getRandomSongs',
  'getScanStatus', 'getSimilarSongs', 'getSong', 'getSongsByGenre', 'getStarred2', 'search3',
]);
const WRITES = new Set(['reportPlayback', 'scrobble', 'setRating', 'star', 'unstar']);

// Set by the backend for every request, so a client cannot supply them.
const RESERVED = new Set(['u', 'p', 't', 's', 'apiKey', 'c', 'v', 'f', 'callback']);

const cleanParams = (input) => Object.fromEntries(
  Object.entries(input ?? {}).filter(([key]) => !RESERVED.has(key)),
);

const SIGN_IN_AGAIN = 'Navidrome no longer accepts your sign-in. Please log in again.';

export function createApp(config, { now = Date.now } = {}) {
  const policy = createAddressPolicy({ lockedUrl: config.navidromeUrl, allowed: config.allowedServers });
  const vault = createVault(config);
  const store = openStore({ dataDir: config.dataDir, vault, sessionDays: config.sessionDays, now });
  const limiter = createLoginLimiter({ now });
  // Navidrome rejects bursts of artwork requests, so queue them per server.
  const artGate = createGate(4);

  const clientFor = (session) => new Navidrome({
    baseUrl: session.serverUrl,
    auth: session.auth,
    extensions: session.serverInfo.extensions,
    policy,
  });

  function requireSession(req, res, next) {
    const token = readCookie(req, SESSION_COOKIE);
    const session = store.session(token);
    if (!session) throw new HttpError(401, 'Please log in.', { code: 'signed-out' });
    // The operator may have locked the server, or tightened the list, since this login.
    policy.guard(session.serverUrl);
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
  api.use(express.json({ limit: '64kb' }));

  api.get('/health', (req, res) => {
    res.status(store.healthy() ? 200 : 503).json({ ok: true });
  });

  api.get('/config', (req, res) => {
    res.set('cache-control', 'no-store').json({ version: VERSION, serverLocked: Boolean(policy.locked) });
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

  api.get('/rest/:endpoint', requireSession, requireCredential, async (req, res) => {
    const { endpoint } = req.params;
    if (!READS.has(endpoint)) throw new HttpError(404, 'Unknown request.');
    const { body, total } = await req.navidrome.callWithTotal(endpoint, cleanParams(req.query));
    if (total !== undefined) res.set('x-total-count', total);
    await sendJson(req, res, body);
  });

  api.post('/rest/:endpoint', requireSession, requireCredential, async (req, res) => {
    const { endpoint } = req.params;
    if (!WRITES.has(endpoint)) throw new HttpError(404, 'Unknown request.');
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

  api.get('/settings', requireSession, (req, res) => {
    res.set('cache-control', 'no-store').json({ settings: store.getData(req.account.accountId, 'settings') });
  });

  api.put('/settings', requireSession, (req, res) => {
    const settings = sanitizeSettings(req.body?.settings);
    store.setData(req.account.accountId, 'settings', settings);
    res.json({ settings });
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

  api.use((req, res, next) => next(new HttpError(404, 'Unknown request.')));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders);
  // The container's own health check speaks plain HTTP to localhost.
  app.use(requireHttps);
  app.use('/api', api);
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

  return { app, store, close: () => store.close() };
}
