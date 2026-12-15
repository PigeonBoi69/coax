// Everything that can be done to a playlist, with the questions each one asks.

import { library } from '../data/library.js';
import { pins } from '../data/pins.js';
import { playlists } from '../data/playlists.js';
import { h } from '../lib/dom.js';
import { count } from '../lib/format.js';
import { buildM3u, matchEntries, parseM3u } from '../lib/m3u.js';
import { isPinned, pin, unpin } from '../playlists/pins.js';
import { ask, choose, confirm, inform } from './dialog.js';
import { report, toast } from './toast.js';

export const playlistHref = (id) => `#/playlist/${encodeURIComponent(id)}`;

const NEW = Symbol('new playlist');

export async function newPlaylist(songs = [], { open = true } = {}) {
  const name = await ask({ title: 'New playlist', label: 'Name', confirm: 'Create' });
  if (!name) return;
  const made = await playlists.create(name, songs.map((song) => song.id));
  if (open) location.hash = playlistHref(made.id);
  else toast(`Saved as “${name}”.`);
}

/** Asks which playlist, then adds whatever `songs()` resolves to. */
export async function addToPlaylist(songs) {
  const mine = (await playlists.list()).filter(playlists.canEdit);
  const id = await choose({
    title: 'Add to playlist',
    choices: [
      { value: NEW, label: 'New playlist…', keep: true },
      ...mine.map((playlist) => ({ value: playlist.id, label: playlist.name, note: count(playlist.songCount, 'track') })),
    ],
  });
  if (!id) return;
  const list = await songs();
  if (!list.length) return toast('There is nothing to add.');
  if (id === NEW) return newPlaylist(list, { open: false });
  await playlists.add(id, list.map((song) => song.id));
  return toast(`Added ${count(list.length, 'track')} to “${mine.find((p) => p.id === id).name}”.`);
}

export async function renamePlaylist(playlist) {
  const name = await ask({ title: 'Rename playlist', label: 'Name', value: playlist.name });
  if (name && name !== playlist.name) await playlists.update(playlist.id, { name });
}

export async function setPublic(playlist, value) {
  await playlists.update(playlist.id, { public: value });
  toast(value ? 'Other people on this server can now see it.' : 'Only you can see it now.');
}

export async function deletePlaylist(playlist) {
  const sure = await confirm({
    title: 'Delete playlist?',
    text: `“${playlist.name}” will be removed from Navidrome. The music itself stays.`,
    confirm: 'Delete',
  });
  if (!sure) return;
  await playlists.remove(playlist.id);
  pins.update((items) => unpin(items, playlist.id));
  if (location.hash === playlistHref(playlist.id)) location.hash = '#/playlists';
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportM3u(playlist) {
  const { name, songs } = await playlists.get(playlist.id);
  const fileName = name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'playlist';
  download(`${fileName}.m3u8`, buildM3u(name, songs), 'audio/x-mpegurl');
}

/** Older players write .m3u in the Windows code page rather than UTF-8. */
async function readText(file) {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

async function importFile(file) {
  const { name, entries } = parseM3u(await readText(file));
  if (!entries.length) return toast('That file does not list any tracks.', { error: true });

  toast('Looking for the tracks in your library…');
  const { found, missing } = matchEntries(entries, await library.allTracks());
  if (!found.length) {
    return inform({
      title: 'Nothing matched',
      text: `None of the ${count(entries.length, 'track')} in that file are in this library.`,
    });
  }
  const made = await playlists.create(name || file.name.replace(/\.m3u8?$/i, ''), found.map((song) => song.id));
  location.hash = playlistHref(made.id);
  if (missing.length) {
    // Let the new page open first: navigating closes dialogs.
    setTimeout(() => inform({
      title: `Imported ${found.length} of ${entries.length}`,
      text: 'These were not found in your library:',
      items: missing,
    }), 50);
  } else {
    toast(`Imported ${count(found.length, 'track')}.`);
  }
  return undefined;
}

export function importM3u() {
  const input = h('input', {
    type: 'file',
    accept: '.m3u,.m3u8,audio/x-mpegurl',
    onChange: () => report(importFile(input.files[0])),
  });
  input.click();
}

const fetchSongs = async (playlist) => (await playlists.get(playlist.id)).songs;

/** The entries of a playlist's menu that follow play / play next / add. */
export function playlistItems(playlist) {
  const pinned = isPinned(pins.items, playlist.id);
  const editable = playlists.canEdit(playlist);
  return [
    { label: pinned ? 'Unpin from sidebar' : 'Pin to sidebar', icon: 'pin', run: () => pins.update((items) => (pinned ? unpin : pin)(items, playlist.id)) },
    { label: 'Add to playlist…', icon: 'playlist', run: () => report(addToPlaylist(() => fetchSongs(playlist))) },
    { label: 'Export as M3U', icon: 'download', run: () => report(exportM3u(playlist)) },
    ...(editable ? [
      'separator',
      { label: 'Rename…', icon: 'edit', run: () => report(renamePlaylist(playlist)) },
      { label: playlist.public ? 'Make private' : 'Make public', icon: playlist.public ? 'lock' : 'globe', run: () => report(setPublic(playlist, !playlist.public)) },
      { label: 'Delete…', icon: 'trash', run: () => report(deletePlaylist(playlist)) },
    ] : []),
  ];
}

export const saveQueue = (app) => report(newPlaylist(app.player.queue.items.map((item) => item.song), { open: false }));
