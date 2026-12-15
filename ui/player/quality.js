// Decides whether to play a file as it is or ask Navidrome to convert it.

const CODEC_TYPES = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  opus: 'audio/ogg; codecs="opus"',
  vorbis: 'audio/ogg; codecs="vorbis"',
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  alac: 'audio/mp4; codecs="alac"',
  wav: 'audio/wav',
};

const SUFFIX_CODECS = { mp3: 'mp3', flac: 'flac', opus: 'opus', ogg: 'vorbis', oga: 'vorbis', aac: 'aac', wav: 'wav' };

/** The API names the container, not the codec, so .m4a has to be inferred. */
export function sourceCodec(song) {
  const suffix = song.suffix?.toLowerCase();
  if (suffix === 'm4a' || suffix === 'mp4') return (song.bitRate ?? 0) > 500 ? 'alac' : 'aac';
  return SUFFIX_CODECS[suffix] ?? '';
}

export function canPlaySong(song, canPlayType) {
  const type = CODEC_TYPES[sourceCodec(song)] ?? song.contentType;
  return !type || canPlayType(type) !== '';
}

/**
 * @returns {{kind: 'original'} | {kind: 'convert', format: 'opus'|'mp3', bitRate: number}}
 */
export function planPlayback(song, { mode, bitRate }, canPlayType) {
  const playable = canPlaySong(song, canPlayType);
  const best = canPlayType(CODEC_TYPES.opus) !== '' ? 'opus' : 'mp3';
  const original = { kind: 'original' };
  const convert = (format) => ({ kind: 'convert', format, bitRate });
  const fits = (song.bitRate ?? 0) <= bitRate;

  if (mode === 'original') return playable ? original : convert(best);
  if (mode === 'auto') return playable && fits ? original : convert(best);
  // A chosen format: a file already in it, and small enough, needs no work.
  return playable && fits && sourceCodec(song) === mode ? original : convert(mode);
}

/** What getTranscodeDecision is told when we want a particular conversion. */
export function conversionProfile({ format, bitRate }) {
  return {
    name: 'Coax',
    platform: 'web',
    maxAudioBitrate: bitRate * 1000,
    maxTranscodingAudioBitrate: bitRate * 1000,
    directPlayProfiles: [],
    transcodingProfiles: [
      { container: format === 'opus' ? 'ogg' : format, audioCodec: format, protocol: 'http', maxAudioChannels: 2 },
    ],
    codecProfiles: [],
  };
}
