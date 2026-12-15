import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BATCH, findSimilar, pickSongs } from '../ui/player/autoplay.js';
import { conversionProfile, planPlayback } from '../ui/player/quality.js';

const flac = { suffix: 'flac', bitRate: 1000 };
const mp3 = { suffix: 'mp3', bitRate: 192 };
const everything = () => 'probably';
const noFlac = (type) => (type === 'audio/flac' ? '' : 'probably');

describe('quality', () => {
  test('original plays the file, unless the browser cannot', () => {
    const setting = { mode: 'original', bitRate: 320 };
    assert.deepEqual(planPlayback(flac, setting, everything), { kind: 'original' });
    assert.deepEqual(planPlayback(flac, setting, noFlac), { kind: 'convert', format: 'opus', bitRate: 320 });
  });

  test('auto converts only what is over the limit', () => {
    const setting = { mode: 'auto', bitRate: 192 };
    assert.equal(planPlayback(mp3, setting, everything).kind, 'original');
    assert.equal(planPlayback(flac, setting, everything).kind, 'convert');
  });

  test('a chosen format leaves alone a small file already in it', () => {
    const setting = { mode: 'mp3', bitRate: 192 };
    assert.equal(planPlayback(mp3, setting, everything).kind, 'original');
    assert.equal(planPlayback({ ...mp3, bitRate: 320 }, setting, everything).kind, 'convert');
    assert.equal(planPlayback(flac, setting, everything).format, 'mp3');
  });

  test('bitrates are sent to Navidrome in bits per second', () => {
    const profile = conversionProfile({ format: 'opus', bitRate: 128 });
    assert.equal(profile.maxAudioBitrate, 128000);
    assert.equal(profile.transcodingProfiles[0].container, 'ogg');
  });
});

const song = (id, artist = id, genre = 'Jazz') => ({ id, artist, genre });
const many = (prefix, n) => Array.from({ length: n }, (_, i) => song(`${prefix}${i}`, `${prefix}${i % 3}`));
const library = ({ similar = [], genre = [], anything = [] }) => ({
  similarSongs: async () => similar,
  randomSongs: async (options) => (options.genre ? genre : anything),
});

describe('autoplay', () => {
  const seed = song('seed', 'Seed Artist');

  test('mixes similar songs with the same genre, without repeats', async () => {
    const found = await findSimilar(library({ similar: many('s', 20), genre: many('g', 20) }), seed, new Set(['s0']));
    assert.equal(found.length, BATCH);
    assert.equal(new Set(found.map((s) => s.id)).size, BATCH);
    assert.ok(!found.some((s) => s.id === 's0' || s.id === 'seed'));
    assert.equal(found.filter((s) => s.id.startsWith('s')).length, 6);
    assert.ok(found.every((s) => s.autoplayed));
  });

  test('falls back to anything when there is little to go on', async () => {
    const found = await findSimilar(library({ anything: many('a', 30) }), seed, new Set());
    assert.equal(found.length, BATCH);
  });

  test('repeats rather than stopping when a tiny library is used up', async () => {
    const only = [song('one'), song('two')];
    const found = await findSimilar(library({ similar: only, anything: only }), seed, new Set(['one', 'two']));
    assert.equal(found.length, 2);
  });

  test('keeps the same artist apart where it can', () => {
    const songs = [song('a', 'X'), song('b', 'X'), song('c', 'Y'), song('d', 'Y')];
    const picked = pickSongs([{ songs }], { random: () => 0.99 });
    assert.ok(picked.every((s, i) => i === 0 || s.artist !== picked[i - 1].artist));
  });
});
