// Reading and writing M3U playlists, and finding their tracks in the library.

const clean = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ');

export function buildM3u(name, songs) {
  const lines = ['#EXTM3U', `#PLAYLIST:${clean(name)}`];
  for (const song of songs) {
    lines.push(`#EXTINF:${Math.round(song.duration || 0)},${clean(song.artist)} - ${clean(song.title)}`);
    lines.push(clean(song.path || `${song.artist}/${song.album}/${song.title}.${song.suffix}`));
  }
  return `${lines.join('\n')}\n`;
}

export function parseM3u(text) {
  let name = '';
  let info = null;
  const entries = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#PLAYLIST:')) {
      name = line.slice(10).trim();
    } else if (line.startsWith('#EXTINF:')) {
      const [, seconds, label = ''] = /^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/.exec(line) ?? [];
      const dash = label.indexOf(' - ');
      info = {
        duration: Number(seconds) > 0 ? Number(seconds) : 0,
        artist: dash < 0 ? '' : label.slice(0, dash).trim(),
        title: (dash < 0 ? label : label.slice(dash + 3)).trim(),
      };
    } else if (!line.startsWith('#')) {
      entries.push({ path: line, duration: 0, artist: '', title: '', ...info });
      info = null;
    }
  }
  return { name, entries };
}

const fold = (text) => String(text ?? '').normalize('NFC').toLowerCase().trim();

function segments(path) {
  let text = path;
  if (/^file:/i.test(text)) {
    try {
      text = decodeURIComponent(new URL(text).pathname);
    } catch {
      // Leave it as it is; it may still match by file name.
    }
  }
  return fold(text.replace(/\\/g, '/')).split('/').filter((part) => part && part !== '.' && part !== '..');
}

/** Remembers only unambiguous keys: two songs under one key match neither. */
function index(songs, keyOf) {
  const map = new Map();
  for (const song of songs) {
    const key = keyOf(song);
    if (key) map.set(key, map.has(key) ? null : song);
  }
  return map;
}

const tail = (parts, length) => (parts.length >= length ? parts.slice(-length).join('/') : '');
const withoutNumber = (fileName) => fileName.replace(/\.[^.]+$/, '').replace(/^\d+([-.]\d+)?[\s._-]+/, '');

/**
 * A playlist made elsewhere rarely has the same folders, so try the most exact
 * description first: the path, then artist and title, then file name, then title.
 */
export function matchEntries(entries, songs) {
  const parts = new Map(songs.map((song) => [song, segments(song.path ?? '')]));
  const byPath = [3, 2, 1].map((length) => [length, index(songs, (song) => tail(parts.get(song), length))]);
  const byName = index(songs, (song) => song.artist && `${fold(song.artist)}\u0000${fold(song.title)}`);
  const byTitle = index(songs, (song) => fold(song.title));

  const found = [];
  const missing = [];
  for (const entry of entries) {
    const path = segments(entry.path);
    let song = null;
    for (const [length, map] of byPath.slice(0, 2)) song ??= map.get(tail(path, length)) ?? null;
    if (!song && entry.artist) song = byName.get(`${fold(entry.artist)}\u0000${fold(entry.title)}`) ?? null;
    song ??= byPath[2][1].get(tail(path, 1)) ?? null;
    if (!song) {
      const title = entry.title || withoutNumber(path.at(-1) ?? '');
      const candidate = byTitle.get(fold(title));
      // A title alone is weak: if the file gave a length, it has to agree.
      if (candidate && (!entry.duration || Math.abs(entry.duration - candidate.duration) <= 3)) song = candidate;
    }
    if (song) found.push(song);
    else missing.push(entry.title || entry.path);
  }
  return { found, missing };
}
