// The pinned playlists and folders in the sidebar. Drag to reorder, or onto a
// folder to put a playlist inside it.

import { pins } from '../data/pins.js';
import { playlistEvents, playlists } from '../data/playlists.js';
import { h, replace } from '../lib/dom.js';
import { movePin, setFolderOpen } from '../playlists/pins.js';
import { cover } from './cover.js';
import { icon } from './icons.js';
import { withMenu } from './menu.js';
import { folderMenu, newFolder, pinnedPlaylistMenu } from './pin-menus.js';
import { newPlaylist, playlistHref } from './playlist-actions.js';
import { report } from './toast.js';

const MARKS = ['is-drop-before', 'is-drop-after', 'is-drop-into'];

export function pinList(app) {
  const list = h('div', { class: 'pin-list' });
  let known = new Map();
  let loaded = false;
  let dragging = null;

  const clearMarks = () => {
    for (const marked of list.querySelectorAll(MARKS.map((mark) => `.${mark}`).join())) marked.classList.remove(...MARKS);
  };

  /** Where a drop on this row would put the thing being dragged. */
  function aim(event, row, entry, folder) {
    const box = row.getBoundingClientRect();
    const share = (event.clientY - box.top) / box.height;
    if (entry.type === 'folder' && dragging.type === 'playlist' && share > 0.25 && share < 0.75) {
      return { mark: 'is-drop-into', to: { folder: entry.id } };
    }
    if (dragging.type === 'folder' && folder) return null;
    const siblings = folder ? folder.items : pins.items.map((item) => item.id);
    const after = share >= 0.5;
    const before = after ? siblings[siblings.indexOf(entry.id) + 1] ?? null : entry.id;
    return { mark: after ? 'is-drop-after' : 'is-drop-before', to: { folder: folder?.id ?? null, before } };
  }

  function draggable(row, entry, folder) {
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      dragging = { type: entry.type, id: entry.id };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', entry.name ?? known.get(entry.id)?.name ?? '');
    });
    row.addEventListener('dragover', (event) => {
      if (!dragging) return;
      const target = aim(event, row, entry, folder);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      clearMarks();
      row.classList.add(target.mark);
    });
    row.addEventListener('drop', (event) => {
      if (!dragging) return;
      event.preventDefault();
      event.stopPropagation();
      const target = aim(event, row, entry, folder);
      const what = dragging;
      dragging = null;
      clearMarks();
      if (target) pins.update((items) => movePin(items, what, target.to));
    });
    row.addEventListener('dragend', () => {
      dragging = null;
      clearMarks();
    });
    return row;
  }

  /** The playlist's artwork, or the playlist symbol if it has none. */
  function picture(playlist) {
    const art = cover(playlist.coverArt, 96);
    art.querySelector('.icon').replaceWith(icon('playlist'));
    return art;
  }

  function playlistRow(entry, folder) {
    const playlist = known.get(entry.id);
    if (!playlist) return null;
    const href = playlistHref(playlist.id);
    return draggable(h('a', {
      href,
      class: `pin${folder ? ' is-nested' : ''}`,
      'aria-current': location.hash === href ? 'page' : undefined,
      onContextmenu: withMenu(() => pinnedPlaylistMenu(app, playlist)),
    }, picture(playlist), h('span', { class: 'truncate', title: playlist.name }, playlist.name)), entry, folder);
  }

  function folderRows(entry) {
    const head = draggable(h('button', {
      class: 'pin pin-folder',
      'aria-expanded': String(entry.open),
      onClick: () => pins.update((items) => setFolderOpen(items, entry.id, !entry.open)),
      onContextmenu: withMenu(() => folderMenu(entry)),
    }, icon(entry.open ? 'down' : 'chevron'), h('span', { class: 'truncate' }, entry.name)), entry, null);
    const inside = { type: 'playlist' };
    return [head, entry.open && entry.items.map((id) => playlistRow({ ...inside, id }, entry))];
  }

  function draw() {
    const rows = pins.items.map((entry) => (entry.type === 'folder' ? folderRows(entry) : playlistRow(entry, null)));
    replace(list, rows);
    if (loaded && !list.children.length) {
      list.append(h('p', { class: 'pin-empty' }, 'Right-click a playlist and choose Pin to sidebar.'));
    }
  }

  async function load() {
    known = new Map((await playlists.list()).map((playlist) => [playlist.id, playlist]));
    loaded = true;
    draw();
  }

  // Dropping on the space below the last row moves to the end.
  list.addEventListener('dragover', (event) => dragging && event.preventDefault());
  list.addEventListener('drop', (event) => {
    if (!dragging) return;
    event.preventDefault();
    const what = dragging;
    dragging = null;
    clearMarks();
    pins.update((items) => movePin(items, what, {}));
  });

  const offs = [pins.on('change', draw), playlistEvents.on('change', () => report(load()))];
  addEventListener('hashchange', draw);
  report(load());

  return {
    element: h('section', { class: 'pins', 'aria-label': 'Pinned playlists' },
      h('div', { class: 'pins-head' },
        h('h3', null, 'Pinned'),
        h('button', { class: 'icon-btn', 'aria-label': 'New folder', title: 'New folder', onClick: () => report(newFolder()) }, icon('folder')),
        h('button', { class: 'icon-btn', 'aria-label': 'New playlist', title: 'New playlist', onClick: () => report(newPlaylist()) }, icon('plus'))),
      list),
    destroy() {
      offs.forEach((off) => off());
      removeEventListener('hashchange', draw);
    },
  };
}
