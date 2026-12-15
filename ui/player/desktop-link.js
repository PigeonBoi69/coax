// Keeps the desktop shell (mini player, tray, notifications) up to date with
// what is playing. A no-op in the browser.

import { api } from '../data/client.js';
import { platform } from '../platform.js';

/** @param {{player: object, settings: object}} deps */
export function connectDesktop({ player, settings }) {
  if (!platform.desktop) return () => {};
  let lastId = null;

  const snapshot = () => {
    const { song } = player;
    return {
      title: song?.title ?? '',
      artist: song?.artist ?? '',
      album: song?.album ?? '',
      art: song?.coverArt ? api.artUrl(song.coverArt, 300) : '',
      playing: Boolean(song) && player.playing,
      position: Math.round(player.position * 10) / 10,
      duration: player.duration || 0,
      hasSong: Boolean(song),
    };
  };
  const push = () => platform.setNowPlaying(snapshot());

  const changed = () => {
    push();
    const { song } = player;
    if (song && song.id !== lastId && settings.values.notifications && !document.hasFocus()) {
      platform.notify({ title: song.title, body: [song.artist, song.album].filter(Boolean).join(' · ') });
    }
    lastId = song?.id ?? null;
  };

  // Position moves every fraction of a second; the mini player only needs it once a second.
  let lastTick = 0;
  const tick = () => {
    const now = Date.now();
    if (now - lastTick < 1000) return;
    lastTick = now;
    push();
  };

  const offs = [player.on('track', changed), player.on('state', push), player.on('time', tick)];
  lastId = player.song?.id ?? null;
  push();
  return () => offs.forEach((off) => off());
}
