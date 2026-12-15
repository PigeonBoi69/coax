// Chooses what to play when the queue runs out: songs like the last one.

export const BATCH = 10;

function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Reorders so the same artist does not play twice running, where avoidable. */
function spread(songs, previousArtist) {
  const waiting = [...songs];
  const out = [];
  let last = previousArtist;
  while (waiting.length) {
    const index = Math.max(0, waiting.findIndex((song) => song.artist !== last));
    const [song] = waiting.splice(index, 1);
    out.push(song);
    last = song.artist;
  }
  return out;
}

/**
 * Takes from each group in turn, up to its `max`, skipping anything already
 * queued or recently heard.
 */
export function pickSongs(groups, { seed, exclude = new Set(), limit = BATCH, random = Math.random }) {
  const taken = new Set(exclude);
  if (seed) taken.add(seed.id);
  const picked = [];
  for (const { songs, max = limit } of groups) {
    let from = 0;
    for (const song of shuffled(songs, random)) {
      if (picked.length >= limit || from >= max) break;
      if (taken.has(song.id)) continue;
      taken.add(song.id);
      picked.push(song);
      from += 1;
    }
  }
  return spread(picked, seed?.artist);
}

/**
 * Navidrome's similar songs first (without an outside service these are mostly
 * the same artist), widened with the same genre, then anything.
 */
export async function findSimilar(library, seed, exclude) {
  const quietly = (request) => request.catch(() => []);
  const [similar, genre] = await Promise.all([
    quietly(library.similarSongs(seed.id)),
    seed.genre ? quietly(library.randomSongs({ genre: seed.genre, size: 60 })) : [],
  ]);
  const groups = [{ songs: similar, max: 6 }, { songs: genre }];
  let picked = pickSongs(groups, { seed, exclude });
  if (picked.length < BATCH) {
    const anything = await quietly(library.randomSongs({ size: 60 }));
    picked = pickSongs([...groups, { songs: anything }], { seed, exclude });
  }
  // A tiny library can be entirely "already queued"; repeating beats silence.
  if (!picked.length) {
    picked = pickSongs([{ songs: [...similar, ...genre] }], { seed, exclude: new Set() });
  }
  return picked.map((song) => ({ ...song, autoplayed: true }));
}
