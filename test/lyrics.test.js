import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { activeLine, parseLyrics } from '../ui/player/lyrics.js';

const set = (synced, lines, extra = {}) => ({ synced, lang: 'eng', line: lines, ...extra });

describe('lyrics', () => {
  test('synced lyrics are preferred, in time order, with the offset applied', () => {
    const body = { lyricsList: { structuredLyrics: [
      set(false, [{ value: 'plain one' }]),
      set(true, [{ start: 5000, value: 'second' }, { start: 1000, value: 'first' }], { offset: -500 }),
    ] } };
    const result = parseLyrics(body);
    assert.equal(result.synced, true);
    assert.deepEqual(result.lines, [{ time: 500, text: 'first' }, { time: 4500, text: 'second' }]);
  });

  test('plain lyrics have no times', () => {
    const result = parseLyrics({ lyricsList: { structuredLyrics: [set(false, [{ value: 'a' }, { value: 'b' }])] } });
    assert.deepEqual(result, { synced: false, lines: [{ time: null, text: 'a' }, { time: null, text: 'b' }] });
  });

  test('nothing, or empty sets, is null', () => {
    assert.equal(parseLyrics({}), null);
    assert.equal(parseLyrics({ lyricsList: { structuredLyrics: [] } }), null);
    assert.equal(parseLyrics({ lyricsList: { structuredLyrics: [set(true, [])] } }), null);
    assert.equal(parseLyrics(null), null);
  });

  test('finds the line being sung', () => {
    const lines = [{ time: 1000 }, { time: 4000 }, { time: 9000 }];
    assert.equal(activeLine(lines, 0), -1);
    assert.equal(activeLine(lines, 1000), 0);
    assert.equal(activeLine(lines, 8999), 1);
    assert.equal(activeLine(lines, 99_999), 2);
    assert.equal(activeLine([], 5), -1);
  });
});
