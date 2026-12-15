// The pinned playlists in the sidebar: their order and folders. The server uses
// this too, so whatever is saved for an account is always well formed.
//
//   [ {type: 'playlist', id},
//     {type: 'folder', id, name, open, items: [playlistId, ...]} ]
//
// A playlist is pinned at most once, and folders do not nest. Every function
// returns a new list.

const MAX_ENTRIES = 500;
const MAX_ID = 128;
const MAX_NAME = 80;

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID;
const folderName = (name) => String(name ?? '').trim().slice(0, MAX_NAME) || 'Folder';

export function sanitizePins(input) {
  const seen = new Set();
  const folders = new Set();
  let left = MAX_ENTRIES;
  const claim = (id) => {
    if (!validId(id) || seen.has(id) || left <= 0) return false;
    seen.add(id);
    left -= 1;
    return true;
  };

  const out = [];
  for (const entry of Array.isArray(input) ? input : []) {
    if (entry?.type === 'playlist' && claim(entry.id)) {
      out.push({ type: 'playlist', id: entry.id });
    } else if (entry?.type === 'folder' && validId(entry.id) && !folders.has(entry.id) && left > 0) {
      folders.add(entry.id);
      left -= 1;
      out.push({
        type: 'folder',
        id: entry.id,
        name: folderName(entry.name),
        open: entry.open !== false,
        items: (Array.isArray(entry.items) ? entry.items : []).filter(claim),
      });
    }
  }
  return out;
}

const copy = (pins) => pins.map((entry) => (entry.type === 'folder' ? { ...entry, items: [...entry.items] } : { ...entry }));

/** Every pinned playlist, in the sidebar's order. */
export const pinnedIds = (pins) => pins.flatMap((entry) => (entry.type === 'folder' ? entry.items : [entry.id]));

export const isPinned = (pins, id) => pins.some((entry) => (entry.type === 'folder'
  ? entry.items.includes(id)
  : entry.id === id));

export const folderOf = (pins, id) => pins.find((entry) => entry.type === 'folder' && entry.items.includes(id)) ?? null;

export function pin(pins, id) {
  return isPinned(pins, id) ? pins : [...copy(pins), { type: 'playlist', id }];
}

export function unpin(pins, id) {
  return copy(pins)
    .filter((entry) => !(entry.type === 'playlist' && entry.id === id))
    .map((entry) => (entry.type === 'folder' ? { ...entry, items: entry.items.filter((item) => item !== id) } : entry));
}

export function addFolder(pins, id, name) {
  return [...copy(pins), { type: 'folder', id, name: folderName(name), open: true, items: [] }];
}

const editFolder = (pins, folderId, changes) => copy(pins).map((entry) => (
  entry.type === 'folder' && entry.id === folderId ? { ...entry, ...changes } : entry));

export const renameFolder = (pins, folderId, name) => editFolder(pins, folderId, { name: folderName(name) });

export const setFolderOpen = (pins, folderId, open) => editFolder(pins, folderId, { open });

/** Deleting a folder keeps its playlists, in the place the folder was. */
export function removeFolder(pins, folderId) {
  return copy(pins).flatMap((entry) => (entry.type === 'folder' && entry.id === folderId
    ? entry.items.map((id) => ({ type: 'playlist', id }))
    : [entry]));
}

/**
 * Moves a pinned playlist or a folder.
 * @param {{type: 'playlist'|'folder', id: string}} what
 * @param {{folder?: string|null, before?: string|null}} to  `before` is the id to
 *   land in front of; without it, the end of the list or folder.
 */
export function movePin(pins, what, { folder = null, before = null } = {}) {
  if (what.id === before) return pins;
  let next = copy(pins);
  let moving;
  if (what.type === 'folder') {
    if (folder) return pins;
    moving = next.find((entry) => entry.type === 'folder' && entry.id === what.id);
    if (!moving) return pins;
    next = next.filter((entry) => entry !== moving);
  } else {
    next = unpin(next, what.id);
    moving = { type: 'playlist', id: what.id };
  }

  if (folder) {
    const target = next.find((entry) => entry.type === 'folder' && entry.id === folder);
    if (!target) return pins;
    const at = target.items.indexOf(before);
    target.items.splice(at < 0 ? target.items.length : at, 0, what.id);
  } else {
    const at = next.findIndex((entry) => entry.id === before);
    next.splice(at < 0 ? next.length : at, 0, moving);
  }
  return next;
}

/** One place up (-1) or down (+1) among its neighbours, for menus. */
export function stepPin(pins, what, delta) {
  const folder = what.type === 'playlist' ? folderOf(pins, what.id) : null;
  const ids = folder ? folder.items : pins.map((entry) => entry.id);
  const from = ids.indexOf(what.id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return pins;
  const before = delta < 0 ? ids[to] : ids[to + 1] ?? null;
  return movePin(pins, what, { folder: folder?.id ?? null, before });
}
