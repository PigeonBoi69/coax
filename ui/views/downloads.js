// What is saved on this computer, what is on its way, and offline mode.

import { confirm } from '../components/dialog.js';
import { cover } from '../components/cover.js';
import { icon } from '../components/icons.js';
import { report, toast } from '../components/toast.js';
import { goOffline, goOnline } from '../data/connection.js';
import { downloads } from '../data/downloads.js';
import { offline } from '../data/offline.js';
import { h, replace } from '../lib/dom.js';
import { bytes, count } from '../lib/format.js';
import { platform } from '../platform.js';
import { viewHead } from './shared.js';

const KIND = { song: 'Song', album: 'Album', artist: 'Artist', playlist: 'Playlist' };
const hrefOf = (entry) => (entry.kind === 'song' ? null : `#/${entry.kind}/${encodeURIComponent(entry.id)}`);

function offlineRow(state) {
  const on = h('button', {
    type: 'button',
    class: 'switch',
    role: 'switch',
    'aria-checked': String(offline.active),
    'aria-label': 'Offline mode',
    onClick: () => report(offline.active ? goOnline() : Promise.resolve(goOffline())),
  });
  const waiting = state.pending
    ? ` ${count(state.pending, 'play')} you made offline will be sent when you are back online.`
    : '';
  return h('div', { class: 'setting' },
    h('div', { class: 'setting-text' },
      h('strong', null, 'Offline mode'),
      h('span', null, `Plays only what is downloaded, and keeps a record of what you listen to.${waiting}`)),
    on);
}

function storage(state) {
  const limited = state.limitBytes > 0;
  const share = limited ? Math.min(100, (state.usedBytes / state.limitBytes) * 100) : 0;
  return h('div', { class: 'setting stacked' },
    h('div', { class: 'setting-text' },
      h('strong', null, `${bytes(state.usedBytes)} used${limited ? ` of ${bytes(state.limitBytes)}` : ''}`),
      h('span', { class: 'folder-path' }, state.directory)),
    limited && h('div', { class: 'meter', role: 'img', 'aria-label': `${Math.round(share)} percent of the limit used` },
      h('i', { style: { width: `${share}%` } })),
    h('div', { class: 'setting-controls' },
      h('button', { class: 'btn', onClick: () => platform.openFolder() }, icon('albums'), 'Show folder')));
}

function trackStatus(track, paused) {
  if (track.state === 'failed') return track.error ?? 'Failed';
  if (track.state === 'active') {
    return track.total ? `${Math.min(99, Math.floor((track.bytes / track.total) * 100))}%` : bytes(track.bytes);
  }
  if (paused) return 'Paused';
  return track.error ? 'Trying again' : 'Waiting';
}

function queueSection(state) {
  if (!state.queue.length) return null;
  const failed = state.queue.filter((track) => track.state === 'failed');
  const off = failed.find((track) => track.code === 'downloads-disabled');
  const rows = state.queue.slice(0, 200).map((track) => {
    const share = track.total ? Math.min(100, (track.bytes / track.total) * 100) : 0;
    return h('li', { class: `queue-row is-${track.state}` },
      h('div', { class: 'media-text' },
        h('span', { class: 'truncate' }, track.title),
        h('span', { class: 'card-sub truncate' }, track.artist)),
      track.state === 'active' && h('div', { class: 'meter small', role: 'img', 'aria-hidden': 'true' },
        h('i', { style: { width: `${share}%` } })),
      h('span', { class: 'queue-status truncate', title: track.error ?? '' }, trackStatus(track, state.paused)),
      track.state === 'failed' && track.code !== 'downloads-disabled' && h('button', {
        class: 'btn', onClick: () => report(downloads.retry(track.id)),
      }, 'Retry'));
  });
  return h('section', { class: 'settings-card' },
    h('div', { class: 'card-head' },
      h('h2', null, `Queue · ${count(state.queue.length, 'track')}`),
      h('span', { class: 'hero-actions' },
        failed.length > 0 && h('button', { class: 'btn', onClick: () => report(downloads.retry()) }, 'Retry failed'),
        h('button', { class: 'btn', onClick: () => report(downloads.pause(!state.paused)) },
          icon(state.paused ? 'play' : 'pause'), state.paused ? 'Resume' : 'Pause'))),
    off && h('p', { class: 'setting-note is-warning' },
      'This Navidrome server has downloads turned off, so nothing can be saved. Ask whoever runs it to turn on downloads (ND_ENABLEDOWNLOADS), then retry.'),
    h('ul', { class: 'queue' }, rows),
    state.queue.length > rows.length && h('p', { class: 'setting-note' }, `And ${state.queue.length - rows.length} more.`));
}

function savedSection(state) {
  const remove = (entry) => async () => {
    const ok = await confirm({
      title: 'Remove this download?',
      text: `${entry.name} will be deleted from this computer. It stays on your server.`,
      confirm: 'Remove',
    });
    if (ok) await downloads.remove(entry.kind, entry.id);
  };
  const sorted = [...state.collections].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  if (!sorted.length) {
    return h('section', { class: 'settings-card' },
      h('h2', null, 'Downloaded'),
      h('p', { class: 'setting-note' }, 'Nothing is downloaded yet. Right-click an album, artist or playlist and choose Download, or use the Download button on its page.'));
  }
  return h('section', { class: 'settings-card' },
    h('div', { class: 'card-head' },
      h('h2', null, 'Downloaded'),
      h('button', {
        class: 'btn',
        onClick: () => report(confirm({
          title: 'Remove every download?',
          text: 'All downloaded music is deleted from this computer. It stays on your server.',
          confirm: 'Remove all',
        }).then((ok) => ok && downloads.removeAll())),
      }, icon('trash'), 'Remove all')),
    h('ul', { class: 'saved' }, sorted.map((entry) => {
      const href = hrefOf(entry);
      const name = href
        ? h('a', { href, class: 'truncate' }, entry.name)
        : h('span', { class: 'truncate' }, entry.name);
      return h('li', { class: 'saved-row' },
        h('div', { class: 'saved-art' }, cover(entry.cover, 96)),
        h('div', { class: 'media-text' }, name,
          h('span', { class: 'card-sub truncate' }, [
            KIND[entry.kind],
            entry.done < entry.songs ? `${entry.done} of ${count(entry.songs, 'track')}` : count(entry.songs, 'track'),
            bytes(entry.bytes),
            entry.auto && 'kept up to date because it is pinned',
          ].filter(Boolean).join(' · '))),
        h('button', { class: 'btn', 'aria-label': `Remove ${entry.name}`, onClick: () => report(remove(entry)()) }, icon('trash')));
    })));
}

export async function downloadsView(app, el) {
  const body = h('div', { class: 'view-pad settings downloads' });
  el.append(viewHead('Downloads'), body);
  await downloads.refresh();

  function draw() {
    const { state } = downloads;
    if (!state) {
      replace(body, h('p', { class: 'setting-note' }, 'Downloads are not available right now.'));
      return;
    }
    replace(body,
      h('section', { class: 'settings-card' }, offlineRow(state), storage(state)),
      queueSection(state),
      savedSection(state));
  }

  const stop = downloads.watch();
  const offChange = downloads.on('change', draw);
  const offMode = offline.on('change', draw);
  draw();
  if (!app.account.roles?.download) toast('This Navidrome server has downloads turned off.', { error: true });
  return () => {
    stop();
    offChange();
    offMode();
  };
}
