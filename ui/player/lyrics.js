// Lyrics from OpenSubsonic's getLyricsBySongId: synced (with times) when the
// server has them, otherwise plain.

/**
 * Picks the best set of lyrics from a response: synced beats plain, and the
 * first of each wins. Returns {synced, lines: [{time, text}]} or null.
 * `time` is in milliseconds, or null for plain lyrics.
 */
export function parseLyrics(body) {
  const sets = body?.lyricsList?.structuredLyrics;
  if (!Array.isArray(sets) || !sets.length) return null;
  const chosen = sets.find((set) => set.synced && set.line?.length) ?? sets.find((set) => set.line?.length);
  if (!chosen) return null;
  const synced = Boolean(chosen.synced);
  const offset = Number(chosen.offset) || 0;
  const lines = chosen.line.map((line) => ({
    time: synced ? Math.max(0, Number(line.start) + offset) : null,
    text: String(line.value ?? ''),
  }));
  if (synced) lines.sort((a, b) => a.time - b.time);
  return { synced, lines };
}

/** Index of the line being sung at `positionMs`, or -1 before the first. */
export function activeLine(lines, positionMs) {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].time <= positionMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}
