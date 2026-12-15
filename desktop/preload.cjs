// The only bridge between the page and the desktop app. The page gets a few
// plain functions, never Node or Electron themselves.

const { contextBridge, ipcRenderer } = require('electron');

const COMMANDS = new Set(['play-pause', 'next', 'previous', 'stop', 'settings', 'mini-player']);

contextBridge.exposeInMainWorld('coaxDesktop', {
  platform: process.platform,
  chooseFolder: () => ipcRenderer.invoke('coax:choose-folder'),
  openFolder: () => ipcRenderer.invoke('coax:open-folder'),
  /** What is playing, for the mini player and the tray. Plain data only. */
  setNowPlaying: (state) => ipcRenderer.send('coax:now-playing', state),
  toggleMiniPlayer: () => ipcRenderer.send('coax:toggle-mini'),
  /** A track-change notification, drawn by the operating system. */
  notify: (info) => ipcRenderer.send('coax:notify', info),
  /** Called when a menu item or a media key asks the player to do something. */
  onCommand(handler) {
    const listener = (event, command) => {
      if (COMMANDS.has(command)) handler(command);
    };
    ipcRenderer.on('coax:command', listener);
    return () => ipcRenderer.removeListener('coax:command', listener);
  },
});
