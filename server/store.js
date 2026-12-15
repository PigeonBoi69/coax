// Accounts and sessions, in SQLite (built into Node, so nothing to compile).
//
// An account is one username on one Navidrome server. Everything a person owns
// hangs off its id, and requests only ever learn that id from their session
// cookie, never from anything the browser sends.

import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS accounts (
    id           INTEGER PRIMARY KEY,
    server_url   TEXT NOT NULL,
    username_key TEXT NOT NULL,
    username     TEXT NOT NULL,
    credential   TEXT,
    server_info  TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    UNIQUE (server_url, username_key)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id);
  CREATE TABLE IF NOT EXISTS user_data (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
  );
`;

const DAY = 86_400_000;
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export function openStore({ dataDir, vault, sessionDays, now = Date.now }) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'coax.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const context = (serverUrl, usernameKey) => `${serverUrl}\n${usernameKey}`;

  const upsertAccount = db.prepare(`
    INSERT INTO accounts (server_url, username_key, username, credential, server_info, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (server_url, username_key)
    DO UPDATE SET username = excluded.username, credential = excluded.credential, server_info = excluded.server_info
    RETURNING id
  `);
  const insertSession = db.prepare(
    'INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  );
  const findSession = db.prepare(`
    SELECT a.id, a.server_url, a.username_key, a.username, a.credential, a.server_info, s.expires_at
    FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ?
  `);
  const findAccount = db.prepare(
    'SELECT id, server_url, username_key, username, credential, server_info FROM accounts WHERE id = ?',
  );
  const listActive = db.prepare(
    'SELECT id, server_url, username_key, username, credential, server_info FROM accounts WHERE credential IS NOT NULL',
  );
  const describe = (row) => ({
    accountId: row.id,
    serverUrl: row.server_url,
    username: row.username,
    auth: row.credential ? vault.open(row.credential, context(row.server_url, row.username_key)) : null,
    serverInfo: JSON.parse(row.server_info),
  });
  const extendSession = db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const deleteAccountSessions = db.prepare('DELETE FROM sessions WHERE account_id = ?');
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at < ?');
  const clearCredential = db.prepare('UPDATE accounts SET credential = NULL WHERE id = ?');
  // A stored credential is only worth keeping while someone is signed in with it.
  const clearOrphaned = db.prepare(`
    UPDATE accounts SET credential = NULL
    WHERE credential IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sessions WHERE account_id = accounts.id)
  `);

  const readData = db.prepare('SELECT value FROM user_data WHERE account_id = ? AND key = ?');
  const writeData = db.prepare(`
    INSERT INTO user_data (account_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT (account_id, key) DO UPDATE SET value = excluded.value
  `);

  function prune() {
    deleteExpired.run(now());
    clearOrphaned.run();
  }
  prune();

  return {
    saveAccount({ serverUrl, username, auth, serverInfo }) {
      const key = username.toLowerCase();
      const credential = vault.seal(auth, context(serverUrl, key));
      return upsertAccount.get(serverUrl, key, username, credential, JSON.stringify(serverInfo), now()).id;
    },

    createSession(accountId) {
      const token = randomBytes(32).toString('base64url');
      insertSession.run(hashToken(token), accountId, now(), now() + sessionDays * DAY);
      return token;
    },

    /** The signed-in account for a cookie value, or null. Sessions slide forward with use. */
    session(token) {
      if (!token) return null;
      const hash = hashToken(token);
      const row = findSession.get(hash);
      if (!row) return null;
      if (row.expires_at < now()) {
        prune();
        return null;
      }
      const renewed = now() + sessionDays * DAY;
      if (renewed - row.expires_at > DAY) extendSession.run(renewed, hash);
      return describe(row);
    },

    /** An account by id, as session() describes it, or null. Used by background work. */
    account(accountId) {
      const row = findAccount.get(accountId);
      return row && describe(row);
    },

    /** Every account that is signed in somewhere, so background work can keep going. */
    activeAccounts() {
      return listActive.all().map(describe);
    },

    endSession(token) {
      deleteSession.run(hashToken(token));
      clearOrphaned.run();
    },

    endAllSessions(accountId) {
      deleteAccountSessions.run(accountId);
      clearOrphaned.run();
    },

    /** Navidrome refused the stored credential: forget it rather than retry. */
    rejectCredential(accountId) {
      clearCredential.run(accountId);
    },

    /** Something the account owns, such as its settings. */
    getData(accountId, key) {
      const row = readData.get(accountId, key);
      return row ? JSON.parse(row.value) : null;
    },

    setData(accountId, key, value) {
      writeData.run(accountId, key, JSON.stringify(value));
    },

    healthy() {
      return db.prepare('SELECT 1 AS ok').get().ok === 1;
    },

    close() {
      db.close();
    },
  };
}
