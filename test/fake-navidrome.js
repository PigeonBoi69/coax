// A stand-in Navidrome with just enough behaviour to test against: separate
// users with their own favourites, API keys, range requests and redirects.

import { createHash } from 'node:crypto';
import http from 'node:http';

export const AUDIO = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));

const EXTENSIONS = ['apiKeyAuthentication', 'formPost', 'transcodeOffset', 'transcoding']
  .map((name) => ({ name, versions: [1] }));

export async function startFakeNavidrome({ users = { alice: 'wonderland', bob: 'builder' }, songs = 3 } = {}) {
  const state = {
    users: { ...users },
    apiKeys: Object.fromEntries(Object.keys(users).map((name) => [`nds_key_${name}`, name])),
    starred: Object.fromEntries(Object.keys(users).map((name) => [name, new Set()])),
    requests: [],
  };
  const library = Array.from({ length: songs }, (_, i) => ({
    id: `song-${i + 1}`, title: `Song ${i + 1}`, artist: 'Fixture', album: 'Fixtures', duration: 30, suffix: 'flac',
  }));

  function authenticate(params) {
    const apiKey = params.get('apiKey');
    if (apiKey) return state.apiKeys[apiKey] ?? null;
    const name = (params.get('u') ?? '').toLowerCase();
    const password = state.users[name];
    if (password === undefined) return null;
    const expected = createHash('md5').update(password + params.get('s')).digest('hex');
    return expected === params.get('t') ? name : null;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    const endpoint = url.pathname.split('/').pop();
    let params = url.searchParams;
    let json;
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (req.headers['content-type']?.startsWith('application/json')) json = JSON.parse(body);
      else params = new URLSearchParams(body);
    }
    state.requests.push({ endpoint, method: req.method, params, headers: req.headers, json });

    const reply = (body, headers = {}) => {
      res.writeHead(200, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify({
        'subsonic-response': { status: 'ok', version: '1.16.1', type: 'navidrome', serverVersion: 'fake', ...body },
      }));
    };
    const fail = (code, message) => reply({ status: 'failed', error: { code, message } });

    if (endpoint === 'getOpenSubsonicExtensions') return reply({ openSubsonicExtensions: EXTENSIONS });
    const user = authenticate(params);
    if (!user) return fail(params.get('apiKey') ? 44 : 40, 'Wrong username or password');

    switch (endpoint) {
      case 'ping':
        return reply({});
      case 'tokenInfo':
        return reply({ tokenInfo: { username: user } });
      case 'getUser':
        return reply({ user: { username: user, downloadRole: true } });
      case 'getStarred2':
        return reply({ starred2: { song: library.filter((s) => state.starred[user].has(s.id)) } });
      case 'star':
        state.starred[user].add(params.get('id'));
        return reply({});
      case 'unstar':
        state.starred[user].delete(params.get('id'));
        return reply({});
      case 'search3': {
        const offset = Number(params.get('songOffset') ?? 0);
        const count = Number(params.get('songCount') ?? 20);
        return reply({ searchResult3: { song: library.slice(offset, offset + count) } });
      }
      case 'getAlbumList2':
        return reply({ albumList2: { album: [] } }, { 'x-total-count': '42' });
      case 'stream': {
        if (!library.some((s) => s.id === params.get('id'))) return fail(70, 'data not found');
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (!range) {
          res.writeHead(200, { 'content-type': 'audio/flac', 'content-length': AUDIO.length, 'accept-ranges': 'bytes' });
          return res.end(AUDIO);
        }
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : AUDIO.length - 1;
        res.writeHead(206, {
          'content-type': 'audio/flac',
          'content-length': end - start + 1,
          'content-range': `bytes ${start}-${end}/${AUDIO.length}`,
          'accept-ranges': 'bytes',
          'set-cookie': 'nd-player=should-not-be-forwarded',
        });
        return res.end(AUDIO.subarray(start, end + 1));
      }
      case 'getCoverArt':
        if (params.get('id') === 'evil') {
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end('<script>alert(1)</script>');
        }
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      case 'getTranscodeDecision':
        return reply({
          transcodeDecision: {
            canDirectPlay: false,
            canTranscode: true,
            transcodeParams: `signed-for-${params.get('mediaId')}`,
            transcodeStream: { container: 'ogg', codec: 'opus', audioBitrate: json.maxAudioBitrate },
          },
        });
      case 'getTranscodeStream': {
        if (params.get('transcodeParams') === 'stale') {
          res.writeHead(410);
          return res.end();
        }
        res.writeHead(200, { 'content-type': 'audio/ogg' });
        return res.end(AUDIO);
      }
      default:
        return fail(70, 'data not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}
