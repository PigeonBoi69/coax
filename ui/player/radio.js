// Instant mix: a queue of songs like the one chosen, to start playing at once.

import { findSimilar } from './autoplay.js';

/** The seed first, then up to `rounds` batches of similar songs, none twice. */
export async function buildRadio(library, seed, { rounds = 3 } = {}) {
  const taken = new Set([seed.id]);
  const songs = [];
  for (let round = 0; round < rounds; round++) {
    const batch = await findSimilar(library, seed, taken);
    const fresh = batch.filter((song) => !taken.has(song.id));
    if (!fresh.length) break;
    for (const { autoplayed, ...song } of fresh) {
      taken.add(song.id);
      songs.push(song);
    }
  }
  const { autoplayed, ...first } = seed;
  return [first, ...songs];
}
