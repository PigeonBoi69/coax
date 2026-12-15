import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { History } from '../ui/data/history.js';
import { computeStats, listeningTime } from '../ui/lib/stats.js';

const memory = () => {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
};

const NOW = new Date(2026, 5, 15, 14, 30).getTime();
const at = (daysAgo, hour = 12) => new Date(2026, 5, 15 - daysAgo, hour).getTime();
const play = (t, id, artist, album, d = 200) => ({ t, id, title: `Song ${id}`, artist, artistId: `a-${artist}`, album, albumId: `al-${album}`, d });

describe('listening stats', () => {
  const history = [
    play(at(0, 9), '1', 'Kestrel', 'Dead'),
    play(at(0, 9), '1', 'Kestrel', 'Dead'),
    play(at(2, 23), '2', 'Vela', 'Tide', 300),
    play(at(10), '3', 'Vela', 'Tide', 100),
    play(at(400), '4', 'Old', 'Gone'),
  ];

  test('counts what falls in the period', () => {
    const week = computeStats(history, { period: 'week', now: NOW });
    assert.equal(week.plays, 3);
    assert.equal(week.seconds, 700);
    assert.equal(week.uniqueSongs, 2);
    assert.equal(week.activeDays, 2);
    assert.equal(computeStats(history, { period: 'month', now: NOW }).plays, 4);
    assert.equal(computeStats(history, { period: 'all', now: NOW }).plays, 5);
  });

  test('ranks by plays, then listening time', () => {
    const month = computeStats(history, { period: 'month', now: NOW });
    assert.deepEqual(month.topSongs.map((s) => [s.id, s.plays]), [['1', 2], ['2', 1], ['3', 1]]);
    assert.deepEqual(month.topArtists.map((a) => [a.name, a.plays]), [['Kestrel', 2], ['Vela', 2]]);
    assert.equal(month.topArtists[0].name, 'Kestrel', 'ties go to more listening, then name');
    assert.equal(month.topAlbums[0].name, 'Dead');
    assert.equal(computeStats(history, { period: 'month', now: NOW, limit: 1 }).topSongs.length, 1);
  });

  test('draws every day, even quiet ones, and the hours', () => {
    const week = computeStats(history, { period: 'week', now: NOW });
    assert.equal(week.daily.length, 7);
    assert.deepEqual(week.daily.map((d) => d.plays), [0, 0, 0, 0, 1, 0, 2]);
    assert.equal(week.perHour[9], 2);
    assert.equal(week.perHour[23], 1);
    assert.equal(computeStats(history, { period: 'all', now: NOW }).daily.length, 30);
  });

  test('an empty history is all zeros', () => {
    const none = computeStats([], { now: NOW });
    assert.deepEqual([none.plays, none.seconds, none.topSongs.length], [0, 0, 0]);
  });

  test('time is written plainly', () => {
    assert.equal(listeningTime(0), '0 min');
    assert.equal(listeningTime(45 * 60), '45 min');
    assert.equal(listeningTime(3 * 3600 + 20 * 60), '3 h 20 min');
  });
});

describe('play history', () => {
  test('is saved, reloaded, and capped', () => {
    const storage = memory();
    const history = new History(storage, 'k');
    history.add({ id: 'a', title: 'A', artist: 'X', duration: 61.4 }, 1000);
    assert.equal(new History(storage, 'k').items[0].d, 61);
    for (let i = 0; i < 5100; i++) history.add({ id: `s${i}`, title: 's' }, i);
    assert.equal(history.items.length, 5000);
    assert.equal(new History(storage, 'k').items.length, 5000);
    history.clear();
    assert.equal(new History(storage, 'k').items.length, 0);
  });

  test('damaged storage is ignored', () => {
    const storage = memory();
    storage.setItem('k', '{not json');
    assert.deepEqual(new History(storage, 'k').items, []);
    storage.setItem('k', JSON.stringify([{ nope: 1 }, { t: 5, id: 'x' }]));
    assert.equal(new History(storage, 'k').items.length, 1);
  });

  test('histories are kept per account', () => {
    const storage = memory();
    new History(storage, 'coax.history.1').add({ id: 'a', title: 'A' });
    assert.equal(new History(storage, 'coax.history.2').items.length, 0);
  });
});
