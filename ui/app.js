import { api, session } from './data/client.js';
import { annotations, library } from './data/library.js';
import { icon } from './components/icons.js';
import { openMenu } from './components/menu.js';
import { nowPlaying } from './components/now-playing.js';
import { playerBar } from './components/player-bar.js';
import { queuePanel } from './components/queue-panel.js';
import { report, toast } from './components/toast.js';
import { h, replace } from './lib/dom.js';
import { enableLongPress } from './lib/long-press.js';
import { findSimilar } from './player/autoplay.js';
import { connectMediaSession } from './player/media-session.js';
import { Player } from './player/player.js';
import { createRouter } from './router.js';
import { settings } from './settings/settings.js';
import { login } from './views/login.js';
import { loading, notice } from './views/shared.js';

const root = document.getElementById('root');
// The first four stay in the phone's tab bar; the rest move under "More".
const NAV = [
  ['home', 'Home', 'home'],
  ['albums', 'Albums', 'albums'],
  ['artists', 'Artists', 'artists'],
  ['tracks', 'Tracks', 'tracks'],
  ['genres', 'Genres', 'genres'],
  ['favourites', 'Favourites', 'heart'],
  ['settings', 'Settings', 'settings'],
];
const PRIMARY = 4;

let config = { serverLocked: false };
let close = null;

function sidebar(app) {
  const { account } = app;
  const links = NAV.map(([route, label, name], i) =>
    h('a', { href: `#/${route}`, class: i < PRIMARY ? '' : 'nav-extra', dataset: { nav: route } }, icon(name), h('span', null, label)));

  const signOutItems = [
    { label: 'Log out', icon: 'logout', run: () => app.signOut(false) },
    { label: 'Log out all devices', icon: 'logout', run: () => app.signOut(true) },
  ];
  const above = (button, items) => () => {
    const box = button.getBoundingClientRect();
    openMenu({ x: box.left, y: box.top - items.length * 36 - 24 }, items);
  };

  const more = h('button', { class: 'nav-more' }, icon('more'), h('span', null, 'More'));
  more.addEventListener('click', above(more, [
    ...NAV.slice(PRIMARY).map(([route, label, name]) => ({ label, icon: name, run: () => { location.hash = `#/${route}`; } })),
    'separator',
    ...signOutItems,
  ]));

  const account$ = h('button', { class: 'icon-btn', 'aria-label': 'Log out', title: 'Log out' }, icon('logout'));
  account$.addEventListener('click', above(account$, signOutItems));

  return {
    element: h('nav', { class: 'sidebar', 'aria-label': 'Library' },
      h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), h('span', null, 'Coax')),
      h('div', { class: 'nav' }, links, more),
      h('div', { class: 'account' },
        h('div', { class: 'account-name' },
          h('div', { class: 'truncate' }, account.username),
          h('div', { class: 'truncate server', title: account.server.url }, new URL(account.server.url).host)),
        account$)),
    select(route) {
      for (const link of links) {
        if (link.dataset.nav === route) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      const tucked = NAV.slice(PRIMARY).some(([name]) => name === route);
      more.classList.toggle('is-current', tucked);
    },
  };
}

async function signedIn(account) {
  replace(root, loading());
  try {
    await settings.load(account);
  } catch (error) {
    replace(root, notice('Coax is not available', error.message, { label: 'Try again', run: () => signedIn(account) }));
    return;
  }

  // Everything kept in this browser is filed under the account it belongs to.
  const app = { account };
  const player = new Player({
    accountKey: account.accountId,
    extensions: account.server.extensions,
    quality: () => settings.quality,
    autoplay: () => settings.values.autoplay,
    similar: (seed, exclude) => findSimilar(library, seed, exclude),
  });
  app.player = player;
  app.signOut = (everywhere) => report(api.logout(everywhere).then(() => signedOut({ forget: true })));

  const side = sidebar(app);
  const main = h('main', { class: 'main' });
  const queue = queuePanel(app, { onClose: () => setQueue(false) });
  const full = nowPlaying(app, {
    onClose: () => full.toggle(false),
    onQueue: () => {
      full.toggle(false);
      setQueue(true);
    },
  });
  const bar = playerBar(app, {
    onToggleQueue: () => setQueue(queue.element.hidden),
    onExpand: () => full.toggle(true),
  });

  function setQueue(show) {
    queue.toggle(show);
    bar.queueButton.setAttribute('aria-pressed', String(show));
  }

  replace(root, h('div', { class: 'shell' }, side.element, main, queue.element, bar.element), full.element);
  const router = createRouter(app, main, side.select);
  const disconnectMedia = connectMediaSession(player);

  const offs = [
    player.on('error', (message) => toast(message, { error: true })),
    player.on('track', () => {
      for (const row of document.querySelectorAll('.track-row.is-current')) row.classList.remove('is-current');
      if (!player.song) return;
      for (const row of document.querySelectorAll(`.track-row[data-song-id="${CSS.escape(player.song.id)}"]`)) {
        row.classList.add('is-current');
      }
    }),
    annotations.on('change', ({ id, changes }) => player.updateSong(id, changes)),
    settings.on('error', (message) => toast(message, { error: true })),
    settings.on('change', (changes) => {
      if ('quality' in changes) player.applyQuality();
      if ('autoplay' in changes) player.emit('state');
      // Screens measure their rows when built, so build the current one again.
      if ('layout' in changes || 'density' in changes) router.refresh({ except: 'settings' });
    }),
  ];

  const onKey = (event) => {
    if (event.code !== 'Space' || event.repeat) return;
    if (event.target.closest('input, select, textarea, button, a, [role="menu"]')) return;
    event.preventDefault();
    player.toggle();
  };
  // A phone can move from home Wi-Fi to mobile data while the app is open.
  const onReturn = () => {
    if (document.visibilityState !== 'visible') return;
    api.session().then(({ network }) => {
      if (network === settings.detected) return;
      settings.detected = network;
      player.applyQuality();
    }, () => {});
  };
  const onLeave = () => player.destroy();
  addEventListener('keydown', onKey);
  addEventListener('pagehide', onLeave);
  document.addEventListener('visibilitychange', onReturn);

  close = ({ forget } = {}) => {
    removeEventListener('keydown', onKey);
    removeEventListener('pagehide', onLeave);
    document.removeEventListener('visibilitychange', onReturn);
    offs.forEach((off) => off());
    disconnectMedia();
    router.destroy();
    bar.destroy();
    full.destroy();
    queue.destroy();
    player.destroy();
    library.forget();
    if (forget) localStorage.removeItem(player.storageKey);
    close = null;
  };
}

function signedOut({ message, forget } = {}) {
  close?.({ forget });
  if (forget) history.replaceState(null, '', location.pathname);
  login(root, { serverLocked: config.serverLocked, message, onSignedIn: signedIn });
}

session.on('ended', (error) => {
  if (close) signedOut({ message: error.message });
});

async function start() {
  settings.restoreAppearance();
  try {
    config = await api.config();
    await signedIn(await api.session());
  } catch (error) {
    if (error.status === 401) {
      // "Please log in" is the form's job; only say something worth reading.
      signedOut({ message: error.message === 'Please log in.' ? '' : error.message });
    } else {
      replace(root, notice('Coax is not available', error.message, { label: 'Try again', run: start }));
    }
  }
}

// Lets the app be installed and reopen instantly. Browsers only allow this over
// HTTPS or on this machine.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

enableLongPress();
start();
