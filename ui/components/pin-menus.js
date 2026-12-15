// Menus for arranging pins. They work without a mouse, and on a phone.

import { pins } from '../data/pins.js';
import {
  addFolder, folderOf, movePin, removeFolder, renameFolder, stepPin,
} from '../playlists/pins.js';
import { playlistMenu } from './actions.js';
import { ask, choose } from './dialog.js';
import { report } from './toast.js';

// randomUUID needs HTTPS or localhost, which is all Coax is ever served on.
const newId = () => `folder-${crypto.randomUUID()}`;

export async function newFolder(thenMove) {
  const name = await ask({ title: 'New folder', label: 'Name', confirm: 'Create' });
  if (!name) return;
  const id = newId();
  pins.update((items) => {
    const next = addFolder(items, id, name);
    return thenMove ? movePin(next, thenMove, { folder: id }) : next;
  });
}

const steps = (what) => [
  { label: 'Move up', icon: 'up', run: () => pins.update((items) => stepPin(items, what, -1)) },
  { label: 'Move down', icon: 'down', run: () => pins.update((items) => stepPin(items, what, 1)) },
];

async function moveToFolder(what) {
  const here = folderOf(pins.items, what.id)?.id ?? '';
  const folders = pins.items.filter((entry) => entry.type === 'folder');
  const target = await choose({
    title: 'Move to folder',
    choices: [
      { value: 'new', label: 'New folder…', keep: true },
      ...(here ? [{ value: 'top', label: 'No folder', keep: true }] : []),
      ...folders.filter((folder) => folder.id !== here).map((folder) => ({ value: folder.id, label: folder.name })),
    ],
  });
  if (target === 'new') await newFolder(what);
  else if (target) pins.update((items) => movePin(items, what, { folder: target === 'top' ? null : target }));
}

export function pinnedPlaylistMenu(app, playlist) {
  const what = { type: 'playlist', id: playlist.id };
  return [
    ...playlistMenu(app, playlist),
    'separator',
    ...steps(what),
    { label: 'Move to folder…', icon: 'folder', run: () => report(moveToFolder(what)) },
  ];
}

export function folderMenu(folder) {
  const rename = async () => {
    const name = await ask({ title: 'Rename folder', label: 'Name', value: folder.name });
    if (name) pins.update((items) => renameFolder(items, folder.id, name));
  };
  return [
    ...steps({ type: 'folder', id: folder.id }),
    { label: 'Rename…', icon: 'edit', run: () => report(rename()) },
    // The playlists stay pinned, so there is nothing to confirm.
    { label: 'Delete folder', icon: 'trash', run: () => pins.update((items) => removeFolder(items, folder.id)) },
  ];
}
