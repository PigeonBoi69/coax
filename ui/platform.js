// The one place that knows whether Coax is running in the desktop app or a
// browser. Features that only exist on the desktop ask here, and are hidden
// everywhere else.

const bridge = globalThis.coaxDesktop;

export const platform = {
  desktop: Boolean(bridge),
  /** 'darwin', 'win32' or 'web'. */
  os: bridge?.platform ?? 'web',
  /** Listens for menu items and media keys. Returns a function that stops. */
  onCommand: (handler) => bridge?.onCommand(handler) ?? (() => {}),
  /** Shows the system's folder picker. Resolves to the folder, or null if cancelled. */
  chooseFolder: () => bridge?.chooseFolder() ?? Promise.resolve(null),
  /** Tells the mini player and tray what is playing. */
  setNowPlaying: (state) => bridge?.setNowPlaying(state),
  toggleMiniPlayer: () => bridge?.toggleMiniPlayer(),
  notify: (info) => bridge?.notify(info),
  /** Shows the downloads folder in Finder or Explorer. */
  openFolder: () => bridge?.openFolder() ?? Promise.resolve(),
};
