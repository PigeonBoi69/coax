// Downloads for the desktop app: what the person asked to keep, the files on
// their disk, and the plays they made while offline.
//
// Everything belongs to an account, and every method takes that account's id
// from the session, never from the request. A download is a row in the
// database plus a file; a "collection" (an album, a playlist, one song) is a
// reason to keep a list of songs, and a song stays while any collection wants it.

import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { readBody, SubsonicError, UpstreamError } from '../core/subsonic.js';
import { sanitizeSettings } from '../ui/settings/schema.js';
import { HttpError } from './http-utils.js';

const CONCURRENCY = 2;
const ATTEMPTS = 3;
const KINDS = new Set(['song', 'album', 'artist', 'playlist']);
const MAX_PENDING_PLAYS = 5000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tracks (
    account_id INTEGER NOT NULL,
    song_id    TEXT NOT NULL,
    state      TEXT NOT NULL,
    path       TEXT,
    bytes      INTEGER NOT NULL DEFAULT 0,
    total      INTEGER,
    format     TEXT,
    error      TEXT,
    error_code TEXT,
    attempts   INTEGER NOT NULL DEFAULT 0,
    meta       TEXT NOT NULL,
    added_at   INTEGER NOT NULL,
    done_at    INTEGER,
    PRIMARY KEY (account_id, song_id)
  );
  CREATE TABLE IF NOT EXISTS collections (
    account_id INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    id         TEXT NOT NULL,
    name       TEXT NOT NULL,
    auto       INTEGER NOT NULL DEFAULT 0,
    song_ids   TEXT NOT NULL,
    cover      TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, kind, id)
  );
  CREATE TABLE IF NOT EXISTS art (
    account_id INTEGER NOT NULL,
    cover_id   TEXT NOT NULL,
    path       TEXT NOT NULL,
    PRIMARY KEY (account_id, cover_id)
  );
  CREATE TABLE IF NOT EXISTS plays (
    id         INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL,
    song_id    TEXT NOT NULL,
    played_at  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** A name that is safe as one path segment on Windows and macOS alike. */
export function safeName(text, fallback = 'Unknown') {
  let name = String(text ?? '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) name = `_${name}`;
  return name.slice(0, 100).trim() || fallback;
}

/** Only what offline browsing and playing need, from Navidrome's song record. */
export function pickSong(song) {
  return {
    id: String(song.id),
    title: song.title,
    artist: song.displayArtist || song.artist,
    artistId: song.artistId,
    album: song.album,
    albumId: song.albumId,
    year: song.year,
    genre: song.genre,
    track: song.track,
    discNumber: song.discNumber,
    duration: song.duration,
    coverArt: song.coverArt,
    contentType: song.contentType,
    suffix: song.suffix,
    bitRate: song.bitRate,
    size: song.size,
    replayGain: song.replayGain,
  };
}

const wanted = (settings) => (settings.mode === 'original'
  ? { endpoint: 'download', label: 'original' }
  : { endpoint: 'stream', label: `${settings.mode}:${settings.bitRate}`, format: settings.mode, bitRate: settings.bitRate });

const extensionOf = (meta, plan) => (plan.endpoint === 'download'
  ? safeName(meta.suffix || 'bin', 'bin').toLowerCase()
  : plan.format);

/**
 * @param {object} deps
 * @param {string} deps.dataDir      where the database lives
 * @param {string} deps.directory    the default place for downloaded music
 * @param {object} deps.store        from openStore()
 * @param {(account: object) => object} deps.clientFor
 */
export function createDownloads({ dataDir, directory, store, clientFor, now = Date.now, retryScale = 1, limitScale = 1 }) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'downloads.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const q = {
    track: db.prepare('SELECT * FROM tracks WHERE account_id = ? AND song_id = ?'),
    tracks: db.prepare('SELECT * FROM tracks WHERE account_id = ?'),
    insertTrack: db.prepare(`INSERT INTO tracks (account_id, song_id, state, meta, added_at) VALUES (?, ?, 'queued', ?, ?)`),
    setMeta: db.prepare('UPDATE tracks SET meta = ? WHERE account_id = ? AND song_id = ?'),
    setState: db.prepare('UPDATE tracks SET state = ?, error = ?, error_code = ?, attempts = ? WHERE account_id = ? AND song_id = ?'),
    setProgress: db.prepare('UPDATE tracks SET bytes = ?, total = ?, format = ? WHERE account_id = ? AND song_id = ?'),
    setDone: db.prepare(`UPDATE tracks SET state = 'done', path = ?, bytes = ?, total = ?, format = ?, error = NULL, error_code = NULL, done_at = ? WHERE account_id = ? AND song_id = ?`),
    deleteTrack: db.prepare('DELETE FROM tracks WHERE account_id = ? AND song_id = ?'),
    queued: db.prepare(`SELECT * FROM tracks WHERE state = 'queued' ORDER BY added_at, rowid`),
    resetActive: db.prepare(`UPDATE tracks SET state = 'queued' WHERE state = 'active'`),
    collection: db.prepare('SELECT * FROM collections WHERE account_id = ? AND kind = ? AND id = ?'),
    collections: db.prepare('SELECT * FROM collections WHERE account_id = ?'),
    putCollection: db.prepare(`
      INSERT INTO collections (account_id, kind, id, name, auto, song_ids, cover, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account_id, kind, id) DO UPDATE SET name = excluded.name, auto = excluded.auto,
        song_ids = excluded.song_ids, cover = excluded.cover, updated_at = excluded.updated_at`),
    deleteCollection: db.prepare('DELETE FROM collections WHERE account_id = ? AND kind = ? AND id = ?'),
    art: db.prepare('SELECT path FROM art WHERE account_id = ? AND cover_id = ?'),
    putArt: db.prepare('INSERT OR REPLACE INTO art (account_id, cover_id, path) VALUES (?, ?, ?)'),
    allArt: db.prepare('SELECT path FROM art WHERE account_id = ?'),
    deleteArt: db.prepare('DELETE FROM art WHERE account_id = ?'),
    addPlay: db.prepare('INSERT INTO plays (account_id, song_id, played_at) VALUES (?, ?, ?)'),
    plays: db.prepare('SELECT * FROM plays WHERE account_id = ? ORDER BY played_at, id LIMIT ?'),
    countPlays: db.prepare('SELECT COUNT(*) AS n FROM plays WHERE account_id = ?'),
    deletePlay: db.prepare('DELETE FROM plays WHERE id = ?'),
    trimPlays: db.prepare('DELETE FROM plays WHERE account_id = ? AND id NOT IN (SELECT id FROM plays WHERE account_id = ? ORDER BY id DESC LIMIT ?)'),
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    putSetting: db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'),
  };
  q.resetActive.run();

  let root = q.getSetting.get('directory')?.value || directory;
  let paused = false;
  const active = new Map();   // "account:song" -> { controller, progress }
  const retryAt = new Map();  // "account:song" -> time
  let timer = null;
  let closed = false;

  const keyOf = (accountId, songId) => `${accountId}:${songId}`;
  const settingsOf = (accountId) => sanitizeSettings(store.getData(accountId, 'settings')).downloads;

  // --- Where files go ---

  function accountFolder(account) {
    const host = new URL(account.serverUrl).host;
    return join(root, `${safeName(account.username, 'account')} @ ${safeName(host, 'server')}`);
  }

  function inside(base, path) {
    const full = resolve(path);
    return full.startsWith(`${resolve(base)}${sep}`);
  }

  function pathFor(account, meta, extension) {
    const base = accountFolder(account);
    const disc = Number(meta.discNumber) > 1 ? `${meta.discNumber}-` : '';
    const number = Number(meta.track) > 0 ? `${disc}${String(meta.track).padStart(2, '0')} ` : '';
    const stem = `${number}${safeName(meta.title, 'Untitled')}`;
    const folder = join(base, safeName(meta.artist), safeName(meta.album, 'Unknown album'));
    let path = join(folder, `${stem}.${extension}`);
    // Two different songs can share a title; neither may overwrite the other.
    const taken = q.tracks.all(account.accountId).some((row) => row.path === path && row.song_id !== meta.id);
    if (taken || (existsSync(path) && !q.track.get(account.accountId, meta.id)?.path)) {
      path = join(folder, `${stem} (${safeName(meta.id).slice(0, 8)}).${extension}`);
    }
    if (!inside(base, path)) throw new Error('That file name is not allowed.');
    return path;
  }

  function removeFiles(row) {
    if (row.path) {
      for (const file of [row.path, `${row.path}.part`]) {
        try {
          rmSync(file, { force: true });
        } catch {
          // Still open on Windows; the abort path below removes it once it is closed.
        }
      }
      // Tidy up folders that are now empty, but never above the music folder.
      for (let dir = dirname(row.path); dir.length > root.length && inside(root, dir); dir = dirname(dir)) {
        try {
          if (readdirSync(dir).length) break;
          rmdirSync(dir);
        } catch {
          break;
        }
      }
    }
  }

  // --- The queue ---

  const usedBytes = (accountId) => {
    let total = 0;
    for (const row of q.tracks.all(accountId)) {
      total += active.get(keyOf(accountId, row.song_id))?.progress.bytes ?? row.bytes;
    }
    return total;
  };

  function schedule() {
    if (closed) return;
    clearTimeout(timer);
    timer = null;
    pump();
    const waits = [...retryAt.values()].map((at) => at - now()).filter((ms) => ms > 0);
    if (waits.length && !paused) timer = setTimeout(schedule, Math.min(...waits) + 20);
  }

  function pump() {
    if (paused) return;
    for (const row of q.queued.all()) {
      if (active.size >= CONCURRENCY) break;
      const key = keyOf(row.account_id, row.song_id);
      if (active.has(key) || (retryAt.get(key) ?? 0) > now()) continue;
      const account = store.account(row.account_id);
      if (!account?.auth) continue; // signed out; it carries on after the next login
      retryAt.delete(key);
      run(account, row).catch(() => {});
    }
  }

  function describeFailure(error) {
    if (error instanceof SubsonicError) {
      if (error.isAuthFailure) return { code: 'signed-out', message: 'Navidrome no longer accepts your sign-in.', retry: false };
      if (error.code === 50) {
        return { code: 'downloads-disabled', message: 'This Navidrome server has downloads turned off.', retry: false };
      }
      if (error.code === 70) return { code: 'gone', message: 'This track is no longer on the server.', retry: false };
    }
    if (error instanceof UpstreamError && error.status === 429) {
      return { code: 'busy', message: 'The server asked for a short wait.', retry: true, wait: Math.max(1, Number(error.retryAfter) || 10) * 1000 };
    }
    if (error?.code === 'ENOSPC') return { code: 'disk', message: 'There is no room left on the disk.', retry: false };
    if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS') {
      return { code: 'folder', message: 'Coax cannot write to the downloads folder.', retry: false };
    }
    if (error?.code === 'limit') return { code: 'limit', message: error.message, retry: false };
    return { code: 'network', message: error?.message || 'The download was interrupted.', retry: true, wait: 4000 };
  }

  async function openAudio(client, plan, id, { range, signal }) {
    const params = plan.endpoint === 'download' ? { id } : { id, format: plan.format, maxBitRate: plan.bitRate };
    const response = await client.open(plan.endpoint, params, { headers: range ? { range } : {}, signal });
    const type = response.headers['content-type'] ?? '';
    if (/json|xml/i.test(type)) {
      const text = await readBody(response, 64 * 1024);
      let failure;
      try {
        failure = JSON.parse(text)['subsonic-response']?.error;
      } catch {
        failure = undefined;
      }
      if (failure) throw new SubsonicError(failure.code, failure.message);
      throw new UpstreamError('The server did not send audio.', { status: response.statusCode });
    }
    if (response.statusCode !== 200 && response.statusCode !== 206) {
      response.resume();
      throw new UpstreamError(`The server answered with HTTP ${response.statusCode}.`, {
        status: response.statusCode, retryAfter: response.headers['retry-after'],
      });
    }
    return response;
  }

  async function run(account, row) {
    const { accountId } = account;
    const key = keyOf(accountId, row.song_id);
    const meta = JSON.parse(row.meta);
    const controller = new AbortController();
    const progress = { bytes: row.bytes, total: row.total };
    let part = null;
    let label = row.format;
    active.set(key, { controller, progress });
    q.setState.run('active', null, null, row.attempts, accountId, row.song_id);

    try {
      const plan = wanted(settingsOf(accountId));
      label = plan.label;
      const extension = extensionOf(meta, plan);
      const limit = settingsOf(accountId).limitGb * 1e9 * limitScale;
      const expected = plan.endpoint === 'download'
        ? Number(meta.size) || 0
        : Math.round(((meta.duration || 0) * plan.bitRate * 1000) / 8);
      if (limit && usedBytes(accountId) - progress.bytes + expected > limit) {
        throw Object.assign(new Error('Your storage limit is full. Raise it in Settings, or remove some downloads.'), { code: 'limit' });
      }

      let target = row.path && row.format === plan.label ? row.path : null;
      target ??= pathFor(account, meta, extension);
      part = `${target}.part`;
      mkdirSync(dirname(target), { recursive: true });

      // A part file only continues if the same kind of file was being fetched,
      // and the server can start from the middle (only the original can).
      let have = 0;
      if (row.format === plan.label && plan.endpoint === 'download' && existsSync(part)) have = statSync(part).size;
      else rmSync(part, { force: true });

      const client = clientFor(account);
      let response = await openAudio(client, plan, meta.id, { range: have ? `bytes=${have}-` : undefined, signal: controller.signal });
      if (have && response.statusCode !== 206) have = 0; // the server sent it all again
      const range = /bytes (\d+)-\d+\/(\d+)/.exec(response.headers['content-range'] ?? '');
      progress.total = range ? Number(range[2]) : Number(response.headers['content-length']) || null;
      if (response.statusCode === 200 && progress.total === null && plan.endpoint === 'download') progress.total = Number(meta.size) || null;
      progress.bytes = have;
      q.setProgress.run(have, progress.total, plan.label, accountId, row.song_id);

      const counter = new Transform({
        transform(chunk, encoding, callback) {
          progress.bytes += chunk.length;
          callback(null, chunk);
        },
      });
      await pipeline(response, counter, createWriteStream(part, { flags: have ? 'a' : 'w' }), { signal: controller.signal });

      if (plan.endpoint === 'download' && progress.total && statSync(part).size !== progress.total) {
        rmSync(part, { force: true });
        throw new Error('The file arrived incomplete.');
      }
      renameSync(part, target);
      const size = statSync(target).size;
      q.setDone.run(target, size, size, plan.label, now(), accountId, row.song_id);
      active.delete(key);
      retryAt.delete(key);
      await fetchArt(account, client, meta.coverArt);
    } catch (error) {
      const current = active.get(key);
      active.delete(key);
      // Shutting down: the database is already closed, and the part file stays for next time.
      if (closed) return;
      if (controller.signal.aborted) {
        // Paused or removed: the part file is kept for pausing, and gone for removing.
        if (q.track.get(accountId, row.song_id)) {
          q.setProgress.run(current?.progress.bytes ?? 0, current?.progress.total ?? null, label, accountId, row.song_id);
          q.setState.run('queued', null, null, row.attempts, accountId, row.song_id);
        } else if (part) {
          rmSync(part, { force: true });
        }
      } else {
        const failure = describeFailure(error);
        if (failure.code === 'signed-out') store.rejectCredential(accountId);
        const attempts = row.attempts + 1;
        if (failure.retry && attempts < ATTEMPTS) {
          retryAt.set(key, now() + (failure.wait ?? 4000) * attempts * retryScale);
          q.setProgress.run(current?.progress.bytes ?? 0, current?.progress.total ?? null, label, accountId, row.song_id);
          q.setState.run('queued', failure.message, failure.code, attempts, accountId, row.song_id);
        } else {
          q.setState.run('failed', failure.message, failure.code, attempts, accountId, row.song_id);
          // The same reason will stop every other track of this server too.
          if (failure.code === 'downloads-disabled') {
            for (const other of q.tracks.all(accountId)) {
              if (other.state === 'queued') q.setState.run('failed', failure.message, failure.code, 0, accountId, other.song_id);
            }
          }
        }
      }
    }
    schedule();
  }

  async function fetchArt(account, client, coverId) {
    if (!coverId || closed || q.art.get(account.accountId, coverId)) return;
    try {
      const response = await client.open('getCoverArt', { id: coverId, size: 600, square: true });
      if (response.statusCode !== 200 || !/^image\//i.test(response.headers['content-type'] ?? '')) {
        response.resume();
        return;
      }
      const dir = join(accountFolder(account), '.art');
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${safeName(coverId, 'cover')}.jpg`);
      await pipeline(response, createWriteStream(path));
      if (!closed) q.putArt.run(account.accountId, coverId, path);
    } catch {
      // Artwork is a nicety; the music matters more.
    }
  }

  // --- Asking for things ---

  async function resolve_(client, { kind, id }) {
    if (kind === 'song') {
      const { song } = await client.call('getSong', { id });
      return { name: song.title, cover: song.coverArt, songs: [song] };
    }
    if (kind === 'album') {
      const { album } = await client.call('getAlbum', { id });
      return { name: album.name, cover: album.coverArt, songs: album.song ?? [] };
    }
    if (kind === 'playlist') {
      const { playlist } = await client.call('getPlaylist', { id });
      return { name: playlist.name, cover: playlist.coverArt, songs: playlist.entry ?? [] };
    }
    const { artist } = await client.call('getArtist', { id });
    const songs = [];
    for (const entry of artist.album ?? []) songs.push(...((await client.call('getAlbum', { id: entry.id })).album.song ?? []));
    return { name: artist.name, cover: artist.coverArt, songs };
  }

  return {
    get directory() {
      return root;
    },

    setDirectory(path) {
      if (typeof path !== 'string' || !path) throw new HttpError(400, 'Choose a folder.');
      mkdirSync(path, { recursive: true });
      root = resolve(path);
      q.putSetting.run('directory', root);
      return root;
    },

    /** Adds an album, artist, playlist or song, and starts fetching. */
    async enqueue(account, { kind, id }, { auto = false } = {}) {
      if (!KINDS.has(kind) || typeof id !== 'string' || !id) throw new HttpError(400, 'Which music should be downloaded?');
      if (!account.serverInfo?.roles?.download) {
        throw new HttpError(403, 'This Navidrome server has downloads turned off. Ask whoever runs it to turn on downloads (ND_ENABLEDOWNLOADS), then try again.', { code: 'downloads-disabled' });
      }
      const found = await resolve_(clientFor(account), { kind, id });
      const songs = found.songs.map(pickSong);
      const existing = q.collection.get(account.accountId, kind, id);
      const keepAuto = existing ? (auto ? existing.auto : 0) : (auto ? 1 : 0);
      q.putCollection.run(account.accountId, kind, id, found.name || 'Untitled', keepAuto, JSON.stringify(songs.map((s) => s.id)), found.cover ?? null, now());

      let queued = 0;
      for (const song of songs) {
        const row = q.track.get(account.accountId, song.id);
        if (!row) {
          q.insertTrack.run(account.accountId, song.id, JSON.stringify(song), now());
          queued += 1;
        } else {
          q.setMeta.run(JSON.stringify(song), account.accountId, song.id);
          if (row.state === 'failed') {
            q.setState.run('queued', null, null, 0, account.accountId, song.id);
            queued += 1;
          }
        }
      }
      schedule();
      return { name: found.name, songs: songs.length, queued };
    },

    /** Stops wanting a collection; files nothing else wants are deleted. */
    remove(account, { kind, id }) {
      q.deleteCollection.run(account.accountId, kind, id);
      this.collect(account.accountId);
    },

    removeAll(account) {
      for (const row of q.collections.all(account.accountId)) q.deleteCollection.run(account.accountId, row.kind, row.id);
      this.collect(account.accountId);
    },

    /** Deletes every track that no collection wants. */
    collect(accountId) {
      const wantedIds = new Set(q.collections.all(accountId).flatMap((row) => JSON.parse(row.song_ids)));
      for (const row of q.tracks.all(accountId)) {
        if (wantedIds.has(row.song_id)) continue;
        const key = keyOf(accountId, row.song_id);
        q.deleteTrack.run(accountId, row.song_id);
        active.get(key)?.controller.abort();
        retryAt.delete(key);
        removeFiles(row);
      }
      if (!q.tracks.all(accountId).length) {
        for (const { path } of q.allArt.all(accountId)) rmSync(path, { force: true });
        q.deleteArt.run(accountId);
      }
      schedule();
    },

    setPaused(value) {
      paused = Boolean(value);
      if (paused) for (const { controller } of active.values()) controller.abort();
      else schedule();
    },

    /** Failed tracks go back in the queue. Pass an id for one, nothing for all. */
    retry(account, songId) {
      for (const row of q.tracks.all(account.accountId)) {
        if (row.state !== 'failed' || (songId && row.song_id !== songId)) continue;
        q.setState.run('queued', null, null, 0, account.accountId, row.song_id);
        retryAt.delete(keyOf(account.accountId, row.song_id));
      }
      schedule();
    },

    list(account) {
      const { accountId } = account;
      const rows = q.tracks.all(accountId);
      const byId = new Map(rows.map((row) => [row.song_id, row]));
      const settings = settingsOf(accountId);
      return {
        directory: root,
        paused,
        usedBytes: usedBytes(accountId),
        limitBytes: settings.limitGb * 1e9 * limitScale,
        pending: q.countPlays.get(accountId).n,
        queue: rows.filter((row) => row.state !== 'done').map((row) => {
          const live = active.get(keyOf(accountId, row.song_id))?.progress;
          const meta = JSON.parse(row.meta);
          return {
            id: row.song_id,
            title: meta.title,
            artist: meta.artist,
            state: row.state,
            bytes: live?.bytes ?? row.bytes,
            total: live?.total ?? row.total ?? (Number(meta.size) || null),
            error: row.error,
            code: row.error_code,
          };
        }),
        collections: q.collections.all(accountId).map((row) => {
          const ids = JSON.parse(row.song_ids);
          const mine = ids.map((id) => byId.get(id)).filter(Boolean);
          return {
            kind: row.kind,
            id: row.id,
            name: row.name,
            auto: Boolean(row.auto),
            cover: row.cover,
            songs: ids.length,
            done: mine.filter((track) => track.state === 'done').length,
            bytes: mine.reduce((sum, track) => sum + (track.state === 'done' ? track.bytes : 0), 0),
          };
        }),
      };
    },

    /** Which collections ({kind, id}) are saved, and whether all of it has arrived. */
    status(account) {
      return this.list(account).collections.map(({ kind, id, songs, done, auto }) => ({ kind, id, songs, done, auto }));
    },

    /** The file for a finished download, or null. */
    fileFor(account, songId) {
      const row = q.track.get(account.accountId, songId);
      if (row?.state !== 'done' || !row.path || !existsSync(row.path)) return null;
      return { path: row.path, meta: JSON.parse(row.meta) };
    },

    artFor(account, coverId) {
      const row = q.art.get(account.accountId, coverId);
      return row && existsSync(row.path) ? row.path : null;
    },

    /** What offline browsing works from. */
    library(account) {
      const songs = q.tracks.all(account.accountId)
        .filter((row) => row.state === 'done' && row.path && existsSync(row.path))
        .map((row) => ({ ...JSON.parse(row.meta), created: new Date(row.done_at).toISOString(), downloadedAt: row.done_at }));
      const playlists = q.collections.all(account.accountId)
        .filter((row) => row.kind === 'playlist')
        .map((row) => ({ id: row.id, name: row.name, cover: row.cover, songIds: JSON.parse(row.song_ids), changed: row.updated_at }));
      return { songs, playlists };
    },

    /** Keeps playlists that are pinned downloaded, and drops ones that no longer are. */
    async syncPinned(account, pinnedIds) {
      if (!settingsOf(account.accountId).keepPinned || !account.serverInfo?.roles?.download) return;
      const keep = new Set(pinnedIds);
      for (const id of keep) {
        try {
          await this.enqueue(account, { kind: 'playlist', id }, { auto: true });
        } catch (error) {
          if (error instanceof SubsonicError && error.code === 70) continue; // deleted since it was pinned
          throw error;
        }
      }
      for (const row of q.collections.all(account.accountId)) {
        if (row.kind === 'playlist' && row.auto && !keep.has(row.id)) this.remove(account, { kind: 'playlist', id: row.id });
      }
    },

    // --- Plays made while offline ---

    addPlay(account, { id, time }) {
      q.addPlay.run(account.accountId, String(id), Number.isFinite(time) ? Math.round(time) : now());
      q.trimPlays.run(account.accountId, account.accountId, MAX_PENDING_PLAYS);
    },

    pendingPlays: (account) => q.countPlays.get(account.accountId).n,

    /** Sends the queued plays, oldest first, each with the time it really happened. */
    async flushPlays(account) {
      const client = clientFor(account);
      let sent = 0;
      for (const play of q.plays.all(account.accountId, 200)) {
        try {
          await client.call('scrobble', { id: play.song_id, time: play.played_at, submission: true });
        } catch (error) {
          // A song that is gone from the server will never be accepted; anything else may be later.
          if (!(error instanceof SubsonicError) || error.code !== 70) {
            if (error instanceof SubsonicError && error.isAuthFailure) store.rejectCredential(account.accountId);
            break;
          }
        }
        q.deletePlay.run(play.id);
        sent += 1;
      }
      return { sent, remaining: q.countPlays.get(account.accountId).n };
    },

    close() {
      closed = true;
      clearTimeout(timer);
      for (const { controller } of active.values()) controller.abort();
      db.close();
    },
  };
}
