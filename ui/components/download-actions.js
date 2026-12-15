// "Download" for songs, albums, artists and playlists. In the desktop app it
// adds to the download queue; in a browser it saves through the browser.

import { api } from '../data/client.js';
import { downloads } from '../data/downloads.js';
import { offline } from '../data/offline.js';
import { h } from '../lib/dom.js';
import { count } from '../lib/format.js';
import { platform } from '../platform.js';
import { confirm } from './dialog.js';
import { icon } from './icons.js';
import { report, toast } from './toast.js';

const OFF = 'This Navidrome server has downloads turned off. Ask whoever runs it to turn on downloads, then try again.';
export const downloadsAllowed = (app) => app.account.roles?.download !== false;

function saveInBrowser(id) {
  h('a', { href: api.saveUrl(id), download: '' }).click();
  toast('Your browser is saving it.');
}

async function queue(kind, item) {
  const { songs, queued } = await downloads.add(kind, item.id);
  toast(queued ? `Downloading ${count(queued, 'track')}.` : songs ? 'Already downloaded.' : 'There is nothing to download.');
}

async function discard(kind, item) {
  const entry = downloads.find(kind, item.id);
  const ok = await confirm({
    title: 'Remove this download?',
    text: `${entry?.name ?? 'It'} will be deleted from this computer. It stays on your server, and you can download it again.`,
    confirm: 'Remove',
  });
  if (ok) {
    await downloads.remove(kind, item.id);
    toast('Download removed.');
  }
}

/** Menu entries for one item. */
export function downloadItems(app, kind, item) {
  const saved = platform.desktop && downloads.find(kind, item.id);
  if (offline.active) {
    return saved ? [{ label: 'Remove download', icon: 'trash', run: () => report(discard(kind, item)) }] : [];
  }
  if (!downloadsAllowed(app)) return [{ label: 'Download', icon: 'download', run: () => toast(OFF, { error: true }) }];
  if (!platform.desktop) {
    return [{ label: kind === 'song' ? 'Download' : 'Download as zip', icon: 'download', run: () => saveInBrowser(item.id) }];
  }
  return [saved
    ? { label: 'Remove download', icon: 'trash', run: () => report(discard(kind, item)) }
    : { label: 'Download', icon: 'download', run: () => report(queue(kind, item)) }];
}

/** The Download button on an album, artist or playlist page. */
export function downloadButton(app, kind, item) {
  if (offline.active) return null;
  const label = h('span', null);
  const button = h('button', { class: 'btn', type: 'button' }, icon('download'), label);
  const iconSlot = () => button.querySelector('svg');

  function draw() {
    const saved = platform.desktop && downloads.find(kind, item.id);
    let name = 'Download';
    let glyph = 'download';
    if (saved) {
      const waiting = saved.done < saved.songs;
      name = waiting ? `Downloading ${saved.done}/${saved.songs}` : 'Downloaded';
      glyph = waiting ? 'download' : 'check';
    }
    label.textContent = name;
    iconSlot().replaceWith(icon(glyph));
    button.classList.toggle('is-on', Boolean(saved));
    button.title = saved ? 'Remove from this computer' : (platform.desktop ? 'Keep this on this computer' : 'Save to this device');
  }

  button.addEventListener('click', () => {
    if (!downloadsAllowed(app)) return toast(OFF, { error: true });
    if (!platform.desktop) return saveInBrowser(item.id);
    return report(downloads.find(kind, item.id) ? discard(kind, item) : queue(kind, item));
  });

  draw();
  if (!platform.desktop) return button;
  const off = downloads.on('change', () => (button.isConnected ? draw() : off()));
  downloads.refresh();
  return button;
}
