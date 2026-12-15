import { api, session } from './data/client.js';
import { goOffline, serverIsDown } from './data/connection.js';
import { downloads } from './data/downloads.js';
import { History } from './data/history.js';
import { annotations, library } from './data/library.js';
import { offline } from './data/offline.js';
import { pins } from './data/pins.js';
import { playlists } from './data/playlists.js';
import { nowPlaying } from './components/now-playing.js';
import { palette as commandPalette } from './components/palette.js';
import { offlinePill } from './components/offline-pill.js';
import { playerBar } from './components/player-bar.js';
import { queuePanel } from './components/queue-panel.js';
import { sidebar } from './components/sidebar.js';
import { report, toast } from './components/toast.js';
import { h, replace } from './lib/dom.js';
import { enableLongPress } from './lib/long-press.js';
import { actionFor, ACTIONS, DEFAULT_KEYS, showCombo } from './lib/shortcuts.js';
import { SLEEP_MINUTES } from './player/sleep-timer.js';
import { findSimilar } from './player/autoplay.js';
import { buildRadio } from './player/radio.js';
import { connectMediaSession } from './player/media-session.js';
import { Player } from './player/player.js';
import { connectDesktop } from './player/desktop-link.js';
import { PartyHost } from './player/party-host.js';
import { ResumeSync } from './player/resume.js';
import { SleepTimer } from './player/sleep-timer.js';
import { RelayClient } from './relay/client.js';
import { Crossplay } from './relay/crossplay.js';
import { deviceIdentity } from './relay/identity.js';
import { platform } from './platform.js';
import { createRouter } from './router.js';
import { settings } from './settings/settings.js';
import { login } from './views/login.js';
import { loading, notice } from './views/shared.js';

const root = document.getElementById('root');
const AUDIO_KEYS = ['gapless', 'crossfade', 'replayGain', 'replayGainPreamp', 'eq', 'visualiser'];
let config = { serverLocked: false };
let close = null;

async function signedIn(account) {
  replace(root, loading());
  playlists.reset(account.username);
  pins.clear();
  try {
    await Promise.all([settings.load(account), pins.load()]);
  } catch (error) {
    replace(root, notice('Coax is not available', error.message, { label: 'Try again', run: () => signedIn(account) }));
    return;
  }

  // Everything kept in this browser is filed under the account it belongs to.
  const app = { account };
  const player = new Player({
    accountKey: account.accountId,
    extensions: account.server.extensions,
    // Downloaded files are played as they are; there is nothing to convert.
    quality: () => (offline.active ? { mode: 'original', bitRate: 320 } : settings.quality),
    autoplay: () => settings.values.autoplay,
    audio: () => settings.values,
    similar: (seed, exclude) => findSimilar(library, seed, exclude),
  });
  app.player = player;
  app.history = new History(localStorage, `coax.history.${account.accountId}`);
  const sleep = new SleepTimer({ player });
  app.sleep = sleep;
  const party = new PartyHost({
    player,
    remote: { status: api.party, start: api.startParty, stop: api.stopParty, collect: api.collectParty },
    loadSong: (id) => api.get('getSong', { id }).then((body) => body.song),
  });
  app.party = party;
  party.on('request', ({ title, by }) => toast(by ? `${by} added “${title}”.` : `A guest added “${title}”.`));
  party.refresh().catch(() => {});

  // Crossplay: see and control this account's other devices. If the relay is
  // not there, the player works on its own.
  const device = deviceIdentity({ platform });
  app.device = device;
  const client = new RelayClient({ device: () => device.describe() });
  const crossplay = new Crossplay({
    player, client, fetchSong: (id) => api.get('getSong', { id }).then((body) => body.song),
  });
  app.crossplay = crossplay;
  // Where the server has it, "resume where you left off" works without the relay too.
  const resume = new ResumeSync({
    player, api, extensions: account.server.extensions, active: () => !offline.active,
  });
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
  app.refresh = () => router.refresh();
  const disconnectMedia = connectMediaSession(player);
  crossplay.start();
  resume.start();
  const pill = offlinePill();
  document.body.append(pill.element);

  const offs = [
    player.on('error', (message) => toast(message, { error: true })),
    crossplay.on('error', (message) => toast(message, { error: true })),
    player.on('played', ({ song, time }) => app.history.add(song, time)),
    player.on('track', () => {
      for (const row of document.querySelectorAll('.track-row.is-current')) row.classList.remove('is-current');
      if (!player.song) return;
      for (const row of document.querySelectorAll(`.track-row[data-song-id="${CSS.escape(player.song.id)}"]`)) {
        row.classList.add('is-current');
      }
    }),
    annotations.on('change', ({ id, changes }) => player.updateSong(id, changes)),
    settings.on('error', (message) => toast(message, { error: true })),
    // The same screens, answered from downloaded music (or from the server again).
    offline.on('change', () => {
      library.forget();
      playlists.refresh().catch(() => {});
      router.refresh();
    }),
    pins.on('error', (message) => toast(message, { error: true })),
    settings.on('change', (changes) => {
      if ('quality' in changes) player.applyQuality();
      if ('autoplay' in changes) player.emit('state');
      if (AUDIO_KEYS.some((key) => key in changes)) player.applyAudioSettings();
      // Screens measure their rows when built, so build the current one again.
      if ('layout' in changes || 'density' in changes) router.refresh({ except: 'settings' });
    }),
  ];

  const mac = platform.os === 'darwin' || /Mac/.test(navigator.platform);
  const goTo = (hash) => () => {
    full.toggle(false);
    location.hash = hash;
  };
  const runAction = {
    'play-pause': () => player.toggle(),
    next: () => player.next(),
    previous: () => player.previous(),
    'volume-up': () => player.setVolume(Math.min(1, player.volume + 0.05)),
    'volume-down': () => player.setVolume(Math.max(0, player.volume - 0.05)),
    mute: () => player.toggleMute(),
    shuffle: () => player.toggleShuffle(),
    repeat: () => player.cycleRepeat(),
    favourite: () => player.song && report(library.setStarred(player.song, !player.song.starred)),
    queue: () => setQueue(queue.element.hidden),
    search: () => {
      full.toggle(false);
      if (location.hash.startsWith('#/search')) main.querySelector('.search-input')?.focus();
      else location.hash = '#/search';
    },
    palette: () => palette.open(),
  };
  const commands = () => [
    ...ACTIONS.filter(({ id }) => id !== 'palette').map(({ id, label }) => ({
      label, run: runAction[id], hint: showCombo(settings.values.shortcuts[id] ?? DEFAULT_KEYS[id], mac),
    })),
    ...[['Home', '#/home'], ['Albums', '#/albums'], ['Artists', '#/artists'], ['Tracks', '#/tracks'], ['Genres', '#/genres'],
      ['Favourites', '#/favourites'], ['Playlists', '#/playlists'], ['Settings', '#/settings'],
      ...(offline.available ? [['Downloads', '#/downloads']] : [])]
      .map(([name, hash]) => ({ label: `Go to ${name}`, run: goTo(hash), hint: 'Go' })),
    { label: 'Open the full-screen player', run: () => player.song && full.toggle(true), hint: 'Player' },
    { label: 'Party: invite guests', run: goTo('#/party'), hint: 'Party' },
    ...(platform.desktop ? [{ label: 'Open the mini player', run: () => platform.toggleMiniPlayer(), hint: 'Window' }] : []),
    ...SLEEP_MINUTES.map((minutes) => ({ label: `Sleep timer: ${minutes} minutes`, run: () => sleep.startMinutes(minutes), hint: 'Timer' })),
    { label: 'Sleep timer: stop after this track', run: () => sleep.stopAfterTrack(), hint: 'Timer' },
    ...(sleep.active ? [{ label: 'Sleep timer: turn off', run: () => sleep.cancel(), hint: 'Timer' }] : []),
    ...(player.song ? [{
      label: `Start radio from ${player.song.title}`,
      hint: 'Radio',
      run: () => report(buildRadio(library, player.song).then((songs) => player.playSongs(songs))),
    }] : []),
  ];
  const palette = commandPalette({
    commands,
    onSearch: (query) => {
      full.toggle(false);
      location.hash = `#/search/${encodeURIComponent(query)}`;
    },
  });
  document.body.append(palette.element);
  const onKey = (event) => {
    const action = actionFor(event, settings.values.shortcuts);
    if (!action) return;
    if (event.repeat && !action.startsWith('volume')) return;
    if (event.target.closest?.('input, select, textarea, [role="menu"], dialog') && action !== 'palette') return;
    if (palette.isOpen && action !== 'palette') return;
    if (action === 'play-pause' && event.target.closest?.('button, a')) return;
    event.preventDefault();
    if (action === 'palette' && palette.isOpen) palette.close();
    else runAction[action]();
  };
  // A phone can move from home Wi-Fi to mobile data while the app is open.
  const onReturn = () => {
    if (document.visibilityState !== 'visible') return;
    client.wake();
    resume.check();
    // Another device may have changed playlists or pins meanwhile.
    pins.load().catch(() => {});
    playlists.refresh().catch(() => {});
    api.session().then(({ network }) => {
      if (network === settings.detected) return;
      settings.detected = network;
      player.applyQuality();
    }, () => {});
  };
  const onLeave = () => {
    resume.save({ keepalive: true });
    player.destroy();
  };
  const onNetwork = () => client.wake();
  if (offline.available) {
    downloads.refresh();
    // Opening the app with no connection should not leave it looking broken.
    if (!offline.active) {
      serverIsDown().then((down) => down && goOffline({ because: 'Your server cannot be reached. Showing the music you have downloaded.' }));
    }
  }
  const stopCommands = platform.onCommand((command) => {
    if (command === 'play-pause') player.toggle();
    else if (command === 'next') player.next();
    else if (command === 'previous') player.previous();
    else if (command === 'stop') player.pause();
    else if (command === 'settings') location.hash = '#/settings';
    else if (command === 'mini-player') platform.toggleMiniPlayer();
  });
  const stopDesktop = connectDesktop({ player, settings });
  addEventListener('keydown', onKey);
  addEventListener('online', onNetwork);
  addEventListener('pagehide', onLeave);
  document.addEventListener('visibilitychange', onReturn);

  close = ({ forget } = {}) => {
    removeEventListener('keydown', onKey);
    removeEventListener('pagehide', onLeave);
    removeEventListener('online', onNetwork);
    document.removeEventListener('visibilitychange', onReturn);
    offs.forEach((off) => off());
    stopCommands();
    pill.destroy();
    pill.element.remove();
    palette.element.remove();
    downloads.clear();
    disconnectMedia();
    router.destroy();
    side.destroy();
    playlists.reset();
    pins.clear();
    bar.destroy();
    full.destroy();
    queue.destroy();
    sleep.cancel();
    stopDesktop();
    party.close();
    crossplay.stop();
    resume.stop();
    player.destroy();
    library.forget();
    if (forget) {
      localStorage.removeItem(player.storageKey);
      localStorage.removeItem(`coax.history.${account.accountId}`);
    }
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
    offline.enable(Boolean(config.offline) && platform.desktop);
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
// HTTPS or on this machine. The desktop app already is installed, and loads its
// files from its own server, so it has no use for one.
if ('serviceWorker' in navigator && !platform.desktop) navigator.serviceWorker.register('sw.js').catch(() => {});

enableLongPress();
start();
