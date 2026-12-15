// Turns a play history into the numbers on the stats page.

export const PERIODS = {
  week: { label: '7 days', days: 7 },
  month: { label: '30 days', days: 30 },
  year: { label: 'This year', days: 365 },
  all: { label: 'All time', days: Infinity },
};

const DAY = 86_400_000;

function top(counts, limit) {
  return [...counts.values()].sort((a, b) => b.plays - a.plays || b.seconds - a.seconds || a.name.localeCompare(b.name)).slice(0, limit);
}

function bump(map, key, base, seconds) {
  const entry = map.get(key) ?? { ...base, plays: 0, seconds: 0 };
  entry.plays += 1;
  entry.seconds += seconds;
  map.set(key, entry);
}

/** `now` and the day boundaries use the person's local time zone. */
export function computeStats(history, { period = 'month', now = Date.now(), limit = 10 } = {}) {
  const days = PERIODS[period]?.days ?? Infinity;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const since = Number.isFinite(days) ? today.getTime() - (days - 1) * DAY : -Infinity;
  const items = history.filter((item) => item.t >= since && item.t <= now + DAY);

  const songs = new Map();
  const artists = new Map();
  const albums = new Map();
  const perHour = new Array(24).fill(0);
  const perDay = new Map();
  let seconds = 0;

  for (const item of items) {
    const length = item.d || 0;
    seconds += length;
    bump(songs, item.id, { id: item.id, name: item.title, artist: item.artist, albumId: item.albumId }, length);
    if (item.artist) bump(artists, item.artistId ?? item.artist, { id: item.artistId, name: item.artist }, length);
    if (item.album) bump(albums, item.albumId ?? item.album, { id: item.albumId, name: item.album, artist: item.artist }, length);
    const when = new Date(item.t);
    perHour[when.getHours()] += 1;
    const key = `${when.getFullYear()}-${when.getMonth() + 1}-${when.getDate()}`;
    perDay.set(key, (perDay.get(key) ?? 0) + 1);
  }

  // A bar for each of the last days, empty ones included, so gaps show.
  const shown = Number.isFinite(days) ? Math.min(days, 30) : 30;
  const daily = [];
  for (let i = shown - 1; i >= 0; i--) {
    const day = new Date(today.getTime() - i * DAY);
    const key = `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
    daily.push({ date: day, plays: perDay.get(key) ?? 0 });
  }

  return {
    plays: items.length,
    seconds,
    uniqueSongs: songs.size,
    activeDays: perDay.size,
    topSongs: top(songs, limit),
    topArtists: top(artists, limit),
    topAlbums: top(albums, limit),
    perHour,
    daily,
  };
}

/** "3 h 20 min", "45 min" or "0 min". */
export function listeningTime(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours.toLocaleString()} h ${minutes % 60} min`;
}
