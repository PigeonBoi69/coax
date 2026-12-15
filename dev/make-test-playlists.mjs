// Adds sample playlists to the throwaway Navidrome from dev/compose.yml: your
// own, a smart one, and a public one belonging to a second test user, so that
// read-only playlists can be tried out. Safe to run again.
//
//   node dev/make-test-playlists.mjs

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASE = 'http://127.0.0.1:4533';
const ADMIN = {
  username: 'admin',
  password: readFileSync(new URL('compose.yml', import.meta.url), 'utf8').match(/ADMINPASSWORD: (\S+)/)[1],
};
// A second throwaway account, only ever on this machine's test server.
const SECOND = { username: 'sam', password: 'coax-dev-second-user' };

async function subsonic(user, endpoint, params = {}) {
  const query = new URLSearchParams({ u: user.username, v: '1.16.1', c: 'coax-seed', f: 'json' });
  query.set('s', 'seed');
  query.set('t', createHash('md5').update(`${user.password}seed`).digest('hex'));
  for (const [key, value] of Object.entries(params)) for (const item of [value].flat()) query.append(key, item);
  const response = await fetch(`${BASE}/rest/${endpoint}`, { method: 'POST', body: query });
  return (await response.json())['subsonic-response'];
}

// Users and smart playlists are only in Navidrome's own API.
const signIn = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ADMIN),
}).then((r) => r.json());
const native = (path, body) => fetch(`${BASE}/api/${path}`, {
  method: body ? 'POST' : 'GET',
  headers: { 'content-type': 'application/json', 'x-nd-authorization': `Bearer ${signIn.token}` },
  body: body && JSON.stringify(body),
}).then((r) => r.json());

const users = await native('user');
if (!users.some((user) => user.userName === SECOND.username)) {
  await native('user', { userName: SECOND.username, name: 'Sam', password: SECOND.password, isAdmin: false });
}

const songs = async (user, genre) => (await subsonic(user, 'getSongsByGenre', { genre, count: 50 }))
  .songsByGenre.song.map((song) => song.id);
const names = (await subsonic(ADMIN, 'getPlaylists')).playlists.playlist?.map((p) => p.name) ?? [];

async function playlist(user, name, ids, changes) {
  if (names.includes(name)) return;
  const made = await subsonic(user, 'createPlaylist', { name, songId: ids });
  if (changes) await subsonic(user, 'updatePlaylist', { playlistId: made.playlist.id, ...changes });
}

await playlist(ADMIN, 'Late night', (await songs(ADMIN, 'Jazz')).slice(0, 8), { comment: 'Slow ones.' });
await playlist(ADMIN, 'Long drive', (await songs(ADMIN, 'Synthwave')).slice(0, 14));
await playlist(SECOND, 'Sam’s folk picks', (await songs(SECOND, 'Folk')).slice(0, 6), { public: 'true' });
if (!names.includes('All the ambient')) {
  await native('playlist', { name: 'All the ambient', rules: { all: [{ is: { genre: 'Ambient' } }], sort: 'title' } });
}
console.log('Test playlists are ready.');
