import { playlistMenu } from '../components/actions.js';
import { cover } from '../components/cover.js';
import { downloadButton } from '../components/download-actions.js';
import { icon } from '../components/icons.js';
import { openMenu, withMenu } from '../components/menu.js';
import { folderMenu, pinnedPlaylistMenu } from '../components/pin-menus.js';
import { importM3u, newPlaylist, playlistHref } from '../components/playlist-actions.js';
import { report, toast } from '../components/toast.js';
import { trackHead, trackTable } from '../components/tracks.js';
import { pins } from '../data/pins.js';
import { playlistEvents, playlists } from '../data/playlists.js';
import { tintFromArt } from '../lib/colour.js';
import { h, replace } from '../lib/dom.js';
import { count, duration } from '../lib/format.js';
import { settings } from '../settings/settings.js';
import { notice, playButtons, viewHead } from './shared.js';

function whose(playlist) {
  if (!playlists.isMine(playlist)) return `By ${playlist.owner}`;
  if (playlist.readonly) return 'Smart playlist';
  return playlist.public ? 'Public' : '';
}

/** A smart playlist has no length until Navidrome has worked it out. */
const size = (playlist) => (playlist.readonly && !playlist.songCount ? '' : count(playlist.songCount, 'track'));

function item(app, playlist, asRow, menuFor = playlistMenu) {
  const href = playlistHref(playlist.id);
  const menu = withMenu(() => menuFor(app, playlist));
  const sub = [whose(playlist), size(playlist)].filter(Boolean).join(' · ');
  const art = h('a', { href, class: 'card-art', tabindex: '-1', 'aria-hidden': 'true' }, cover(playlist.coverArt, asRow ? 96 : 300));
  const title = h('a', { href, class: 'card-title truncate', title: playlist.name }, playlist.name);
  if (asRow) {
    return h('div', { class: 'media-row', onContextmenu: menu },
      art, h('div', { class: 'media-text' }, title, h('span', { class: 'card-sub truncate' }, sub)));
  }
  return h('div', { class: 'card', onContextmenu: menu }, art, title, h('span', { class: 'card-sub truncate' }, sub));
}

function collectionOf(app, list) {
  const asRows = settings.values.layout === 'list';
  return h('div', { class: asRows ? 'playlist-rows' : 'grid' }, list.map((playlist) => item(app, playlist, asRows)));
}

export async function playlistsView(app, el) {
  const body = h('div', { class: 'view-pad' });
  el.append(viewHead('Playlists',
    h('button', { class: 'btn', onClick: () => importM3u() }, icon('upload'), 'Import M3U'),
    h('button', { class: 'btn btn-primary', onClick: () => report(newPlaylist()) }, icon('plus'), 'New playlist')), body);

  async function draw() {
    const list = await playlists.list();
    if (!list.length) {
      replace(body, notice('No playlists yet', 'Make one here, or right-click any track or album and choose Add to playlist.'));
      return;
    }
    const byId = new Map(list.map((playlist) => [playlist.id, playlist]));
    // Phones have no sidebar, so the pins and their folders are shown here.
    const pinned = pins.items.length > 0 && h('section', { class: 'pinned-section' },
      pins.items.map((entry) => {
        if (entry.type === 'playlist') return byId.has(entry.id) && item(app, byId.get(entry.id), true, pinnedPlaylistMenu);
        return [
          h('h2', { class: 'folder-title', onContextmenu: withMenu(() => folderMenu(entry)) }, icon('folder'), entry.name),
          entry.items.filter((id) => byId.has(id)).map((id) => item(app, byId.get(id), true, pinnedPlaylistMenu)),
        ];
      }));
    replace(body, pinned, collectionOf(app, list));
  }

  await draw();
  const offs = [playlistEvents.on('change', () => report(draw())), pins.on('change', () => report(draw()))];
  return () => offs.forEach((off) => off());
}

export async function playlistView(app, el, { id }) {
  let data = await playlists.get(id);
  let table = null;
  let dragging = null;
  let writing = Promise.resolve();
  const editable = () => playlists.canEdit(data);
  const songs = async () => data.songs;

  /** Shows the change at once, then saves; a failure reloads what is really there. */
  function change(nextSongs, save) {
    data.songs = nextSongs;
    data.songCount = nextSongs.length;
    table.refresh();
    drawMeta();
    writing = writing.then(save).catch(async (error) => {
      toast(error.message, { error: true });
      await reload();
    });
  }

  async function reload() {
    data = await playlists.get(id);
    table?.refresh();
    drawMeta();
  }

  function move(from, to) {
    if (from === to || to < 0 || to >= data.songs.length) return;
    const before = data.songs.map((song) => song.id);
    const next = [...data.songs];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next, async () => {
      // Rewriting the order would undo changes made elsewhere since we loaded.
      const now = (await playlists.get(id)).songs.map((song) => song.id);
      if (now.join() !== before.join()) throw new Error('This playlist changed somewhere else, so it was reloaded. Try again.');
      await playlists.reorder(id, next.map((song) => song.id));
    });
  }

  const remove = (index) => change(data.songs.filter((_, i) => i !== index), () => playlists.removeAt(id, [index]));

  function rowOptions(index) {
    if (!editable()) return {};
    const clearMark = () => el.querySelector('.is-drop-before')?.classList.remove('is-drop-before');
    return {
      extra: [
        index > 0 && { label: 'Move up', icon: 'up', run: () => move(index, index - 1) },
        index < data.songs.length - 1 && { label: 'Move down', icon: 'down', run: () => move(index, index + 1) },
        { label: 'Remove from playlist', icon: 'close', run: () => remove(index) },
      ].filter(Boolean),
      attrs: {
        draggable: 'true',
        onDragstart: (event) => {
          dragging = index;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', data.songs[index].title);
        },
        onDragover: (event) => {
          if (dragging === null) return;
          event.preventDefault();
          clearMark();
          event.currentTarget.classList.add('is-drop-before');
        },
        onDrop: (event) => {
          event.preventDefault();
          clearMark();
          // Dropping "before row N": removing an earlier row shifts N down by one.
          if (dragging !== null) move(dragging, dragging < index ? index - 1 : index);
          dragging = null;
        },
        onDragend: () => {
          dragging = null;
          clearMark();
        },
        onKeydown: (event) => {
          if (event.key === 'Delete') remove(index);
          if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
          }
        },
      },
    };
  }

  const title = h('h1', null);
  const meta = h('div', { class: 'hero-meta' });
  const comment = h('p', { class: 'hero-comment' });
  const kind = h('div', { class: 'hero-kind' });
  const more = h('button', {
    class: 'icon-btn',
    'aria-label': 'More',
    onClick: () => {
      const box = more.getBoundingClientRect();
      openMenu({ x: box.left, y: box.bottom + 4 }, playlistMenu(app, data));
    },
  }, icon('more'));

  const picture = cover(data.coverArt, 600);
  const hero = h('header', { class: 'hero', onContextmenu: withMenu(() => playlistMenu(app, data)) },
    picture,
    h('div', { class: 'hero-text' }, kind, title, meta, comment,
      h('div', { class: 'hero-actions' }, playButtons(app, songs), downloadButton(app, 'playlist', data), more)));

  const empty = h('p', { class: 'notice' });
  function drawMeta() {
    title.textContent = data.name;
    comment.textContent = data.comment ?? '';
    comment.hidden = !data.comment;
    kind.textContent = !playlists.isMine(data) ? `Playlist by ${data.owner} · read only`
      : data.readonly ? 'Smart playlist · read only'
        : data.public ? 'Public playlist' : 'Private playlist';
    meta.textContent = [count(data.songs.length, 'track'), data.songs.length && duration(data.songs.reduce((sum, song) => sum + (song.duration || 0), 0))]
      .filter(Boolean).join(' · ');
    empty.hidden = data.songs.length > 0;
    empty.textContent = editable()
      ? 'This playlist is empty. Right-click any track or album and choose Add to playlist.'
      : 'This playlist is empty.';
  }

  table = trackTable(app, { scroller: el, songs: () => data.songs, rowOptions });
  drawMeta();
  tintFromArt(hero, picture);
  el.append(hero, h('div', { class: 'tracks' }, trackHead(), table.element), empty);
  table.draw();

  // Renames, visibility and additions made from menus.
  const off = playlistEvents.on('change', (list) => {
    if (!list.some((playlist) => playlist.id === id)) return;
    writing = writing.then(reload).catch(() => {});
  });

  return () => {
    off();
    table.destroy();
  };
}
