import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  estimatePosition, LIMITS, relayUrlFrom, sanitizeCommand, sanitizeDevice, sanitizeIds, sanitizeState,
} from '../ui/relay/protocol.js';

describe('relay protocol: messages from devices', () => {
  test('a device description is cleaned up', () => {
    assert.deepEqual(sanitizeDevice({ id: 'abc', name: '  Kitchen  ', type: 'phone' }), {
      id: 'abc', name: 'Kitchen', type: 'phone', canPlay: true,
    });
    assert.equal(sanitizeDevice({ id: 'abc', name: 'x'.repeat(200) }).name.length, LIMITS.nameLength);
    assert.equal(sanitizeDevice({ id: 'abc', name: '' }).name, 'Device');
    assert.equal(sanitizeDevice({ id: 'abc', type: 'toaster' }).type, 'other');
    assert.equal(sanitizeDevice({ id: 'abc', canPlay: false }).canPlay, false);
    for (const bad of [null, 'x', [], {}, { id: '' }, { id: 7 }, { id: 'x'.repeat(65) }]) {
      assert.equal(sanitizeDevice(bad), null);
    }
  });

  test('song id lists must be plain strings and not too long', () => {
    assert.deepEqual(sanitizeIds(['a', 'b']), ['a', 'b']);
    assert.equal(sanitizeIds(['a', 2]), null);
    assert.equal(sanitizeIds('a'), null);
    assert.equal(sanitizeIds(new Array(LIMITS.queue + 1).fill('a')), null);
  });

  test('a playback state is clamped and defaulted', () => {
    const state = sanitizeState({ queue: ['a', 'b'], index: 9, positionMs: -5, playing: 'yes', volume: 4, repeat: 'sideways' });
    assert.deepEqual(state, {
      queue: ['a', 'b'], index: 1, positionMs: 0, playing: false, volume: 1, muted: false, repeat: 'off', shuffle: false,
    });
    assert.equal(sanitizeState({ queue: [], index: 3, positionMs: 0 }).index, -1);
    assert.equal(sanitizeState({ queue: ['a'], index: 0, positionMs: 'soon' }), null);
    assert.equal(sanitizeState({ queue: 'a', index: 0, positionMs: 0 }), null);
    assert.equal(sanitizeState(null), null);
  });

  test('commands are checked against what each one takes', () => {
    assert.deepEqual(sanitizeCommand('pause', { junk: 1 }), { cmd: 'pause', args: {} });
    assert.deepEqual(sanitizeCommand('seek', { positionMs: 1234.6, extra: true }), { cmd: 'seek', args: { positionMs: 1235 } });
    assert.deepEqual(sanitizeCommand('volume', { value: 3 }), { cmd: 'volume', args: { value: 1 } });
    assert.deepEqual(sanitizeCommand('queue.set', { ids: ['a'] }), {
      cmd: 'queue.set', args: { ids: ['a'], index: 0, positionMs: 0, play: true },
    });
    assert.deepEqual(sanitizeCommand('queue.move', { from: 2, to: 0 }).args, { from: 2, to: 0 });
    assert.equal(sanitizeCommand('seek', { positionMs: 'x' }), null);
    assert.equal(sanitizeCommand('repeat', { mode: 'twice' }), null);
    assert.equal(sanitizeCommand('queue.add', { ids: [] }), null);
    assert.equal(sanitizeCommand('rm -rf', {}), null);
    assert.equal(sanitizeCommand('toString', {}), null);
    assert.equal(sanitizeCommand('__proto__', {}), null);
  });
});

describe('relay protocol: helpers', () => {
  test('a playing device is estimated forward; a paused one stays put', () => {
    assert.equal(estimatePosition({ playing: true, positionMs: 1000 }, 5000, 7500), 3500);
    assert.equal(estimatePosition({ playing: false, positionMs: 1000 }, 5000, 7500), 1000);
    assert.equal(estimatePosition({ playing: true, positionMs: 1000 }, 5000, 4000), 1000);
  });

  test('a typed relay address becomes a WebSocket URL', () => {
    assert.equal(relayUrlFrom('coax.example.com'), 'wss://coax.example.com/relay');
    assert.equal(relayUrlFrom(' https://coax.example.com/ '), 'wss://coax.example.com/relay');
    assert.equal(relayUrlFrom('http://192.168.1.5:8787'), 'ws://192.168.1.5:8787/relay');
    assert.equal(relayUrlFrom('https://example.com/coax'), 'wss://example.com/coax/relay');
    assert.equal(relayUrlFrom('wss://example.com/relay'), 'wss://example.com/relay');
    assert.equal(relayUrlFrom(''), null);
    assert.equal(relayUrlFrom('ftp://example.com'), null);
    assert.equal(relayUrlFrom('https://me:secret@example.com'), null);
    assert.equal(relayUrlFrom('not a url at all'), null);
  });
});
