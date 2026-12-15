// What the mini player window may do: show the state it is sent, and ask for
// a few playback commands. Nothing else.

const { contextBridge, ipcRenderer } = require('electron');

const COMMANDS = new Set(['play-pause', 'next', 'previous', 'show-main', 'close-mini']);

contextBridge.exposeInMainWorld('coaxMini', {
  platform: process.platform,
  command: (name) => {
    if (COMMANDS.has(name)) ipcRenderer.send('coax:mini-command', name);
  },
  onState(handler) {
    const listener = (event, state) => handler(state);
    ipcRenderer.on('coax:mini-state', listener);
    ipcRenderer.send('coax:mini-ready');
    return () => ipcRenderer.removeListener('coax:mini-state', listener);
  },
});
