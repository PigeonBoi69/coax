// A stand-in Navidrome with just enough behaviour to test against: separate
// users with their own favourites, API keys, range requests and redirects.

import { createHash } from 'node:crypto';
import http from 'node:http';

export const AUDIO = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));

const EXTENSIONS = ['apiKeyAuthentication', 'formPost', 'transcodeOffset', 'transcoding']
  .map((name) => ({ name, versions: [1] }));

export async function startFakeNavidrome({ users = { alice: 'wonderland', bob: 'builder' }, songs = 3, evil = false } = {}) {
  const state = {
    users: { ...users },
    apiKeys: Object.fromEntries(Object.keys(users).map((name) => [`nds_key_${name}`, name])),
    starred: Object.fromEntries(Object.keys(users).map((name) => [name, new Set()])),
    requests: [],
    downloadRole: true,
    // For download tests: hold the first reply part-way, or cut the connection.
    gate: null,
    cutAfter: 0,
    unreachable: false,
    queues: {},
    stations: [],
  };
  const library = Array.from({ length: songs }, (_, i) => ({
    id: `song-${i + 1}`,
    title: `Song ${i + 1}`,
    artist: 'Fixture',
    artistId: 'artist-1',
    album: 'Fixtures',
    albumId: 'album-1',
    track: i + 1,
    coverArt: 'album-1',
    size: AUDIO.length,
    duration: 30,
    suffix: 'flac',
    contentType: 'audio/flac',
  }));

  // A song whose names try to climb out of the downloads folder.
  if (evil) {
    library.push({
      id: 'song-evil', title: '../../escape: the song?', artist: '..', album: '..', albumId: 'album-evil', track: 1,
      size: AUDIO.length, duration: 30, suffix: 'flac', contentType: 'audio/flac',
    });
  }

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
    if (state.unreachable) return req.socket.destroy();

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
        return reply({ user: { username: user, downloadRole: state.downloadRole } });
      case 'getSong': {
        const song = library.find((s) => s.id === params.get('id'));
        return song ? reply({ song }) : fail(70, 'data not found');
      }
      case 'getAlbum':
        return params.get('id') === 'album-1'
          ? reply({ album: { id: 'album-1', name: 'Fixtures', artist: 'Fixture', artistId: 'artist-1', coverArt: 'album-1', song: library } })
          : fail(70, 'data not found');
      case 'getArtist':
        return reply({ artist: { id: 'artist-1', name: 'Fixture', album: [{ id: 'album-1', name: 'Fixtures' }] } });
      case 'getPlaylist':
        return params.get('id') === 'pl-1'
          ? reply({ playlist: { id: 'pl-1', name: 'Mix', owner: user, coverArt: 'album-1', entry: library.slice(0, 2) } })
          : fail(70, 'data not found');
      case 'scrobble':
        return reply({});
      case 'savePlayQueue':
      case 'savePlayQueueByIndex': {
        const ids = params.getAll('id');
        state.queues[user] = {
          entry: ids.map((id) => library.find((s) => s.id === id)).filter(Boolean),
          current: params.get('current') ?? undefined,
          currentIndex: params.has('currentIndex') ? Number(params.get('currentIndex')) : undefined,
          position: Number(params.get('position') ?? 0),
          changed: new Date().toISOString(),
          changedBy: 'Coax',
          username: user,
        };
        return reply({});
      }
      case 'getInternetRadioStations':
        return reply({ internetRadioStations: { internetRadioStation: state.stations } });
      case 'getPlayQueue':
      case 'getPlayQueueByIndex': {
        const saved = state.queues[user];
        const key = endpoint === 'getPlayQueue' ? 'playQueue' : 'playQueueByIndex';
        if (!saved) return reply({ [key]: undefined });
        const { current, currentIndex, ...rest } = saved;
        return reply({ [key]: endpoint === 'getPlayQueue' ? { ...rest, current } : { ...rest, currentIndex } });
      }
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
      case 'download':
      case 'stream': {
        if (endpoint === 'download' && !state.downloadRole) return fail(50, 'downloads are disabled');
        if (endpoint === 'download' && ['album-1', 'artist-1', 'pl-1'].includes(params.get('id'))) {
          res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="Fixtures.zip"' });
          return res.end(Buffer.from('PK'));
        }
        if (!library.some((s) => s.id === params.get('id'))) return fail(70, 'data not found');
        // A converted stream: no length, no ranges.
        if (endpoint === 'stream' && params.get('format') && params.get('format') !== 'raw') {
          res.writeHead(200, { 'content-type': 'audio/mpeg' });
          return res.end(AUDIO.subarray(0, 2000));
        }
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (!range) {
          res.writeHead(200, {
            'content-type': 'audio/flac',
            'content-length': AUDIO.length,
            'accept-ranges': 'bytes',
            ...(endpoint === 'download' ? { 'content-disposition': 'attachment; filename="x.flac"' } : {}),
          });
          if (endpoint === 'download' && (state.gate || state.cutAfter)) {
            const first = state.cutAfter || 1000;
            res.write(AUDIO.subarray(0, first));
            if (state.cutAfter) return res.destroy();
            return state.gate.then(() => (res.destroyed ? undefined : res.end(AUDIO.subarray(first))));
          }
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
      case 'createPlaylist':
        return reply({ playlist: { id: 'new', name: params.get('name'), owner: user } });
      case 'updatePlaylist':
        // Navidrome refuses changes to another person's playlist.
        return params.get('playlistId')?.startsWith(`${user}-`)
          ? reply({})
          : fail(50, 'User is not authorized for the given operation');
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
