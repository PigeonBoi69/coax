// Lock screen, notification and hardware media key controls.

import { api } from '../data/client.js';

export function connectMediaSession(player) {
  if (!('mediaSession' in navigator)) return () => {};
  const media = navigator.mediaSession;

  const actions = {
    play: () => player.toggle(),
    pause: () => player.pause(),
    previoustrack: () => player.previous(),
    nexttrack: () => player.next(),
    seekto: (details) => player.seek(details.seekTime),
    stop: () => player.pause(),
  };
  const setActions = (handlers) => {
    for (const [action, handler] of Object.entries(handlers)) {
      try {
        media.setActionHandler(action, handler);
      } catch {
        // This browser does not offer that control.
      }
    }
  };
  setActions(actions);

  const track = () => {
    const { song } = player;
    media.metadata = song && new MediaMetadata({
      title: song.title,
      artist: song.artist ?? '',
      album: song.album ?? '',
      artwork: song.coverArt
        ? [96, 300, 600].map((size) => ({ src: api.artUrl(song.coverArt, size), sizes: `${size}x${size}` }))
        : [],
    });
  };
  const position = () => {
    media.playbackState = player.song ? (player.playing ? 'playing' : 'paused') : 'none';
    const duration = player.duration;
    if (!duration || !media.setPositionState) return;
    media.setPositionState({ duration, position: Math.min(player.position, duration), playbackRate: 1 });
  };

  const offs = [
    player.on('track', track),
    player.on('track', position),
    player.on('state', position),
    player.on('source', position),
    player.on('time', position),
  ];
  track();
  position();

  return () => {
    offs.forEach((off) => off());
    setActions(Object.fromEntries(Object.keys(actions).map((action) => [action, null])));
    media.metadata = null;
    media.playbackState = 'none';
  };
}
