import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { rank } from '../ui/components/palette.js';
import { actionFor, comboOf, sanitizeShortcuts, showCombo } from '../ui/lib/shortcuts.js';

const key = (k, extra = {}) => ({ key: k, code: k === ' ' ? 'Space' : `Key${k.toUpperCase()}`, ...extra });

describe('shortcuts', () => {
  test('key presses become combinations', () => {
    assert.equal(comboOf(key('k', { metaKey: true })), 'Mod+K');
    assert.equal(comboOf(key('k', { ctrlKey: true })), 'Mod+K');
    assert.equal(comboOf(key(' ')), 'Space');
    assert.equal(comboOf({ key: 'ArrowRight', shiftKey: true }), 'Shift+ArrowRight');
    assert.equal(comboOf({ key: '/', shiftKey: false }), '/');
    assert.equal(comboOf({ key: 'Shift', shiftKey: true }), null);
    assert.equal(comboOf(key('m')), 'M');
  });

  test('defaults work, and the person’s own choices replace them', () => {
    assert.equal(actionFor(key(' ')), 'play-pause');
    assert.equal(actionFor(key('k', { ctrlKey: true })), 'palette');
    assert.equal(actionFor(key('x')), null);
    assert.equal(actionFor(key('x'), { mute: 'X' }), 'mute');
    assert.equal(actionFor(key('m'), { mute: 'X' }), null, 'the old key is free');
    assert.equal(actionFor(key('m'), { mute: 'None' }), null);
  });

  test('saved shortcuts are checked', () => {
    assert.deepEqual(sanitizeShortcuts({ mute: 'X', next: 'Shift+ArrowRight', nope: 'Y', repeat: 'a b', shuffle: 'None' }), {
      mute: 'X', shuffle: 'None',
    });
    assert.deepEqual(sanitizeShortcuts(null), {});
    assert.deepEqual(sanitizeShortcuts({ mute: 'Mod+Alt+Shift+Q+' }), {});
  });

  test('combinations read naturally', () => {
    assert.equal(showCombo('Mod+K'), 'Ctrl + K');
    assert.equal(showCombo('Mod+K', true), '⌘ K');
    assert.equal(showCombo('Shift+ArrowUp'), 'Shift + ↑');
    assert.equal(showCombo('None'), 'None');
  });
});

describe('command palette ranking', () => {
  const commands = [{ label: 'Go to Albums' }, { label: 'Albums are great' }, { label: 'Play or pause' }, { label: 'Shuffle' }];
  test('every word must match, and earlier matches come first', () => {
    assert.deepEqual(rank(commands, 'alb').map((c) => c.label), ['Albums are great', 'Go to Albums']);
    assert.deepEqual(rank(commands, 'play pause').map((c) => c.label), ['Play or pause']);
    assert.deepEqual(rank(commands, 'zzz'), []);
    assert.equal(rank(commands, '').length, 4);
  });
});
