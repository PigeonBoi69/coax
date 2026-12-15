import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Queue } from '../ui/player/queue.js';
import { countsAsPlay, Scrobbler } from '../ui/player/scrobbler.js';

const songs = (...ids) => ids.map((id) => ({ id, duration: 100 }));
const order = (queue) => queue.items.map((item) => item.song.id).join('');
// Deterministic "shuffle": Fisher-Yates with a fixed choice reverses nothing by luck.
const queue = () => new Queue({ random: () => 0 });

describe('queue', () => {
  test('loads a list and starts where asked', () => {
    const q = queue();
    q.load(songs('a', 'b', 'c'), 1);
    assert.equal(q.current.id, 'b');
  });

  test('"play next" goes right after the current track, "add" goes to the end', () => {
    const q = queue();
    q.load(songs('a', 'b'), 0);
    q.add(songs('z'));
    q.playNext(songs('x', 'y'));
    assert.equal(order(q), 'axybz');
    assert.equal(q.current.id, 'a');
  });

  test('moving entries keeps the same track current', () => {
    const q = queue();
    q.load(songs('a', 'b', 'c', 'd'), 1);
    q.move(3, 0);
    assert.equal(order(q), 'dabc');
    assert.equal(q.current.id, 'b');
    q.move(2, 3);
    assert.equal(order(q), 'dacb');
    assert.equal(q.current.id, 'b');
  });

  test('removing entries', () => {
    const q = queue();
    q.load(songs('a', 'b', 'c'), 1);
    assert.equal(q.remove(0), false);
    assert.equal(q.current.id, 'b');
    assert.equal(q.remove(0), true);
    assert.equal(q.current.id, 'c');
    assert.equal(q.remove(0), true);
    assert.equal(q.current, null);
  });

  test('the same song can be queued twice and removed singly', () => {
    const q = queue();
    q.load(songs('a'), 0);
    q.add(songs('a'));
    q.remove(1);
    assert.equal(order(q), 'a');
  });

  test('shuffle keeps what has played and can be undone', () => {
    const q = queue();
    q.load(songs('a', 'b', 'c', 'd', 'e'), 1);
    q.setShuffle(true);
    assert.equal(order(q).slice(0, 2), 'ab');
    assert.notEqual(order(q), 'abcde');
    q.setShuffle(false);
    assert.equal(order(q), 'abcde');
    assert.equal(q.current.id, 'b');
  });

  test('loading while shuffled opens on the chosen track', () => {
    const q = queue();
    q.setShuffle(true);
    q.load(songs('a', 'b', 'c', 'd'), 2);
    assert.equal(q.current.id, 'c');
    assert.equal(q.index, 0);
    q.setShuffle(false);
    assert.equal(order(q), 'abcd');
  });

  test('tracks added while shuffled keep a sensible place when unshuffled', () => {
    const q = queue();
    q.load(songs('a', 'b', 'c'), 0);
    q.setShuffle(true);
    q.playNext(songs('n'));
    q.add(songs('z'));
    q.setShuffle(false);
    assert.equal(order(q), 'anbcz');
  });

  test('repeat modes decide what follows', () => {
    const q = queue();
    q.load(songs('a', 'b'), 1);
    assert.equal(q.nextIndex({ auto: true }), null);
    q.repeat = 'all';
    assert.equal(q.nextIndex({ auto: true }), 0);
    q.repeat = 'one';
    assert.equal(q.nextIndex({ auto: true }), 1);
    q.jump(0);
    assert.equal(q.nextIndex(), 1, 'pressing Next leaves a repeated track');
  });

  test('previous wraps only when repeating the queue', () => {
    const q = queue();
    q.load(songs('a', 'b'), 0);
    assert.equal(q.previousIndex(), null);
    q.repeat = 'all';
    assert.equal(q.previousIndex(), 1);
  });

  test('survives being saved and restored, shuffle included', () => {
    const q = queue();
    q.load(songs('a', 'b', 'c', 'd'), 0);
    q.setShuffle(true);
    q.repeat = 'all';
    const copy = queue();
    copy.restore(JSON.parse(JSON.stringify(q.snapshot())));
    assert.equal(order(copy), order(q));
    assert.equal(copy.repeat, 'all');
    copy.setShuffle(false);
    assert.equal(order(copy), 'abcd');
  });

  test('a very long queue is saved as a window around the current track', () => {
    const q = queue();
    q.load(Array.from({ length: 5000 }, (_, i) => ({ id: String(i) })), 3000);
    const saved = q.snapshot(1000);
    assert.equal(saved.songs.length, 1000);
    assert.equal(saved.songs[saved.index].id, '3000');
  });
});

describe('play counting', () => {
  test('needs half the track, or four minutes', () => {
    assert.equal(countsAsPlay(49, 100), false);
    assert.equal(countsAsPlay(50, 100), true);
    assert.equal(countsAsPlay(239, 1000), false);
    assert.equal(countsAsPlay(240, 1000), true);
  });

  const recorder = (canReport) => {
    const sent = [];
    const scrobbler = new Scrobbler({ canReport, now: () => 5000, send: (name, params) => sent.push({ name, ...params }) });
    return { sent, scrobbler };
  };
  const listen = (scrobbler, from, to) => {
    for (let t = from; t <= to; t++) scrobbler.progress(t);
  };

  test('counts one play, and never through reportPlayback as well', () => {
    const { sent, scrobbler } = recorder(true);
    scrobbler.start({ id: 's', duration: 100 });
    listen(scrobbler, 1, 100);
    scrobbler.stop();
    const counted = sent.filter((s) => s.name === 'scrobble');
    assert.equal(counted.length, 1);
    assert.deepEqual(counted[0], { name: 'scrobble', id: 's', submission: true, time: 5000 });
    const reports = sent.filter((s) => s.name === 'reportPlayback');
    assert.deepEqual(reports.map((r) => r.state), ['starting', 'stopped']);
    assert.ok(reports.every((r) => r.ignoreScrobble === true));
  });

  test('seeking to the end is not listening', () => {
    const { sent, scrobbler } = recorder(false);
    scrobbler.start({ id: 's', duration: 100 });
    listen(scrobbler, 1, 10);
    scrobbler.progress(95);
    listen(scrobbler, 96, 100);
    assert.equal(sent.filter((s) => s.submission === true).length, 0);
  });

  test('without reportPlayback, "now playing" uses a non-submitting scrobble', () => {
    const { sent, scrobbler } = recorder(false);
    scrobbler.start({ id: 's', duration: 100 });
    assert.deepEqual(sent, [{ name: 'scrobble', id: 's', submission: false }]);
  });
});
