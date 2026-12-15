const numbers = new Intl.NumberFormat();

export function time(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** "1 hr 12 min", for the length of an album. */
export function duration(seconds = 0) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} hr ${minutes % 60} min` : `${minutes} min`;
}

export const number = (n) => numbers.format(n);

export const count = (n, noun) => `${number(n)} ${noun}${n === 1 ? '' : 's'}`;

const FORMATS = { m4a: 'M4A', flac: 'FLAC', mp3: 'MP3', opus: 'Opus', ogg: 'Ogg', vorbis: 'Vorbis', aac: 'AAC' };
const LOSSLESS = new Set(['flac', 'wav', 'aiff', 'ape', 'wv']);

const formatName = (name) => FORMATS[name] ?? name?.toUpperCase() ?? '';

/**
 * What the file is, and what is being sent when that differs.
 * @param {{format: string, bitRate: number} | null} converted
 */
export function playbackFormat(song, converted) {
  const describe = (name, rate) => [formatName(name), rate && `${number(rate)} kbps`].filter(Boolean).join(' · ');
  const source = describe(song.suffix, song.bitRate);
  if (!converted) {
    return { text: source, kind: LOSSLESS.has(song.suffix) ? 'lossless' : 'original', title: 'Playing the original file' };
  }
  // Short enough for the player bar; the full story is in the tooltip.
  const sent = describe(converted.format, converted.bitRate);
  return {
    text: `${formatName(song.suffix)} → ${sent}`,
    kind: 'converting',
    title: `Converted by Navidrome from ${source} to ${sent}`,
  };
}

/** 1536 becomes "1.5 KB". */
export function bytes(size = 0) {
  if (size < 1000) return `${size} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = size;
  let unit = -1;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
