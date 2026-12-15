// The desktop app: the same server and interface as the Docker image, running on
// this computer and shown in its own window.

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, screen, session, shell, Tray } from 'electron';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { listenOnLan } from '../server/party.js';
import { readVaultKey } from './vault-key.js';
import { loadWindowState, saveWindowState } from './window-state.js';

const HERE = dirname(fileURLToPath(import.meta.url));
// A fixed port keeps the address, and so the browser storage that goes with it,
// the same from one launch to the next.
const FIRST_PORT = 47321;
const PORT_TRIES = 20;

app.setName('Coax');

// Lets the operating system's media keys and Now Playing controls reach the page,
// where navigator.mediaSession already handles them.
app.commandLine.appendSwitch('enable-features', 'HardwareMediaKeyHandling,MediaSessionService');

if (!app.requestSingleInstanceLock()) app.quit();

let backend = null;
let win = null;
let origin = '';
let mini = null;
let tray = null;
let nowPlaying = { hasSong: false, playing: false, title: '', artist: '' };

function listen(server) {
  return new Promise((resolve, reject) => {
    let port = FIRST_PORT;
    const attempt = () => {
      const http = server.listen(port, '127.0.0.1');
      http.once('listening', () => resolve({ http, port }));
      http.once('error', (error) => {
        if (error.code === 'EADDRINUSE' && port < FIRST_PORT + PORT_TRIES) {
          port += 1;
          attempt();
        } else {
          reject(error);
        }
      });
    };
    attempt();
  });
}

async function startBackend() {
  const dataDir = join(app.getPath('userData'), 'data');
  // Saved logins are encrypted, but there is still no reason for other accounts to read the folder.
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const config = {
    port: 0,
    host: '127.0.0.1',
    dataDir,
    navidromeUrl: '',
    allowedServers: [],
    // On a personal computer, reaching a server at home is the point.
    allowLocal: true,
    // Music goes in the person's own Music folder unless they pick another.
    downloads: { directory: process.env.COAX_DOWNLOADS_DIR || join(app.getPath('music'), 'Coax') },
    secretKey: await readVaultKey(dataDir, safeStorage),
    trustProxy: false,
    sessionDays: 90,
    // Crossplay goes to the relay named in Settings, with this app's own login.
    relayBridge: true,
    // Party guests are on the local network, so the guest page gets its own listener there.
    party: { lan: (guest) => listenOnLan(guest) },
  };
  const { app: express, downloads, attach, close } = createApp(config);
  const { http, port } = await listen(express);
  attach(http);
  backend = { http, close, downloads };
  origin = `http://127.0.0.1:${port}`;
}

const send = (command) => {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('coax:command', command);
};

function buildMenu() {
  const mac = process.platform === 'darwin';
  const template = [
    ...(mac ? [{
      label: 'Coax',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : [{
      label: 'File',
      submenu: [
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }]),
    { role: 'editMenu' },
    {
      label: 'Playback',
      submenu: [
        { label: 'Play / Pause', click: () => send('play-pause') },
        { label: 'Next', accelerator: 'CmdOrCtrl+Alt+Right', click: () => send('next') },
        { label: 'Previous', accelerator: 'CmdOrCtrl+Alt+Left', click: () => send('previous') },
        { label: 'Stop', click: () => send('stop') },
        { type: 'separator' },
        { label: 'Mini Player', accelerator: 'CmdOrCtrl+Shift+M', click: () => toggleMini() },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }]),
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openWindow() {
  const dataDir = join(app.getPath('userData'), 'data');
  const visible = (x, y, width, height) => screen.getAllDisplays().some(({ workArea: a }) => (
    x < a.x + a.width - 40 && x + width > a.x + 40 && y >= a.y - 10 && y < a.y + a.height - 40
  ));
  const state = loadWindowState(dataDir, visible);

  win = new BrowserWindow({
    ...state,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Coax',
    backgroundColor: '#0b0d10',
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // Music keeps playing when the window is behind others.
      backgroundThrottling: false,
    },
  });
  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => saveWindowState(dataDir, win));
  win.on('closed', () => { win = null; });

  const { webContents } = win;
  // The window shows Coax and nothing else. Links to anywhere else open in the
  // person's own browser.
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  win.loadURL(origin);
}

function showMain() {
  if (!win || win.isDestroyed()) {
    openWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** A small always-on-top window with the track and the main controls. */
function toggleMini() {
  if (mini && !mini.isDestroyed()) {
    mini.close();
    return;
  }
  mini = new BrowserWindow({
    width: 380,
    height: 96,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: 'Coax mini player',
    backgroundColor: '#131418',
    show: false,
    webPreferences: {
      preload: join(HERE, 'mini-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  // Above full-screen apps and every desktop, which is what a mini player is for.
  mini.setAlwaysOnTop(true, 'floating');
  mini.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mini.once('ready-to-show', () => mini.show());
  mini.on('closed', () => { mini = null; });
  mini.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mini.webContents.on('will-navigate', (event) => event.preventDefault());
  mini.loadURL(`${origin}/mini/index.html`);
}

function updateTray() {
  if (!tray) return;
  const { hasSong, playing, title, artist } = nowPlaying;
  tray.setToolTip(hasSong ? `${title}${artist ? ` – ${artist}` : ''}` : 'Coax');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: hasSong ? title : 'Nothing playing', enabled: false },
    ...(hasSong && artist ? [{ label: artist, enabled: false }] : []),
    { type: 'separator' },
    { label: playing ? 'Pause' : 'Play', enabled: hasSong, click: () => send('play-pause') },
    { label: 'Next', enabled: hasSong, click: () => send('next') },
    { label: 'Previous', enabled: hasSong, click: () => send('previous') },
    { type: 'separator' },
    { label: 'Mini Player', click: () => toggleMini() },
    { label: 'Show Coax', click: () => showMain() },
    { type: 'separator' },
    { label: 'Quit Coax', click: () => app.quit() },
  ]));
}

function createTray() {
  const dir = join(HERE, 'assets');
  const mac = process.platform === 'darwin';
  const image = nativeImage.createFromPath(join(dir, mac ? 'trayTemplate.png' : 'tray.png'));
  if (mac) image.setTemplateImage(true);
  tray = new Tray(image);
  // On Windows a click on the icon brings the window back; the menu is on right-click.
  tray.on('click', () => { if (!mac) showMain(); });
  updateTray();
}

// Only the app's own page may ask for these.
const fromApp = (event) => origin !== '' && event.senderFrame?.url.startsWith(`${origin}/`);

ipcMain.handle('coax:choose-folder', async (event) => {
  if (!fromApp(event) || !backend || !win) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose where to keep downloaded music',
    defaultPath: backend.downloads.directory,
    properties: ['openDirectory', 'createDirectory'],
  });
  return canceled || !filePaths[0] ? null : backend.downloads.setDirectory(filePaths[0]);
});

ipcMain.handle('coax:open-folder', async (event) => {
  if (!fromApp(event) || !backend) return;
  mkdirSync(backend.downloads.directory, { recursive: true });
  await shell.openPath(backend.downloads.directory);
});

// The page tells the shell what is playing; the shell keeps only a copy of the text.
const text = (value, limit) => (typeof value === 'string' ? value.slice(0, limit) : '');
ipcMain.on('coax:now-playing', (event, state) => {
  if (!fromApp(event) || typeof state !== 'object' || !state) return;
  const art = typeof state.art === 'string' && state.art.startsWith('/api/') ? state.art : '';
  const next = {
    hasSong: state.hasSong === true,
    playing: state.playing === true,
    title: text(state.title, 200),
    artist: text(state.artist, 200),
    album: text(state.album, 200),
    art,
    position: Number.isFinite(state.position) ? state.position : 0,
    duration: Number.isFinite(state.duration) ? state.duration : 0,
  };
  const changed = next.title !== nowPlaying.title || next.artist !== nowPlaying.artist || next.playing !== nowPlaying.playing || next.hasSong !== nowPlaying.hasSong;
  nowPlaying = next;
  if (changed) updateTray();
  if (mini && !mini.isDestroyed() && !mini.webContents.isLoading()) mini.webContents.send('coax:mini-state', next);
});
ipcMain.on('coax:mini-ready', (event) => {
  if (mini && !mini.isDestroyed() && event.sender === mini.webContents) mini.webContents.send('coax:mini-state', nowPlaying);
});
ipcMain.on('coax:toggle-mini', (event) => {
  if (fromApp(event)) toggleMini();
});
ipcMain.on('coax:mini-command', (event, command) => {
  if (!mini || mini.isDestroyed() || event.sender !== mini.webContents || !fromApp(event)) return;
  if (command === 'close-mini') mini.close();
  else if (command === 'show-main') showMain();
  else send(command);
});
ipcMain.on('coax:notify', (event, info) => {
  if (!fromApp(event) || !Notification.isSupported() || !info || typeof info !== 'object') return;
  new Notification({ title: text(info.title, 120) || 'Coax', body: text(info.body, 200), silent: true }).show();
});

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(async () => {
  try {
    await startBackend();
  } catch (error) {
    dialog.showErrorBox('Coax could not start', error.message);
    app.quit();
    return;
  }
  // No camera, microphone, location or anything else is ever needed.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  buildMenu();
  createTray();
  openWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
  else if (mini && !mini.isDestroyed()) mini.close();
});

app.on('before-quit', () => {
  backend?.http.close();
  backend?.http.closeAllConnections();
  backend?.close();
  backend = null;
});
