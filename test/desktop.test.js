import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { AddressError, createAddressPolicy } from '../core/address-policy.js';
import { readVaultKey } from '../desktop/vault-key.js';
import { loadWindowState } from '../desktop/window-state.js';
import { platform } from '../ui/platform.js';

// A stand-in for the operating system's keychain: reversible, but not plain text.
const keychain = (available = true) => ({
  isAsyncEncryptionAvailable: async () => available,
  encryptStringAsync: async (text) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
  decryptStringAsync: async (buffer) => {
    const text = buffer.toString();
    if (!text.startsWith('sealed:')) throw new Error('not ours');
    return { shouldReEncrypt: false, result: Buffer.from(text.slice(7), 'hex').toString() };
  },
});

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'coax-desktop-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('desktop credential key', () => {
  test('is made once, kept by the system, and the same on the next launch', async () => {
    const first = await readVaultKey(dir, keychain());
    assert.ok(first.length >= 32);
    assert.equal(await readVaultKey(dir, keychain()), first);
    assert.ok(!readFileSync(join(dir, 'secret.key.enc'), 'utf8').includes(first), 'the key is not on disk in the clear');
  });

  test('is not replaced when it cannot be unlocked', async () => {
    writeFileSync(join(dir, 'secret.key.enc'), 'something else');
    await assert.rejects(readVaultKey(dir, keychain()), /could not be unlocked/);
    assert.equal(readFileSync(join(dir, 'secret.key.enc'), 'utf8'), 'something else');
  });

  test('defers to the server’s own key file when the system offers no storage', async () => {
    assert.equal(await readVaultKey(dir, keychain(false)), '');
  });
});

describe('desktop address policy', () => {
  test('allows servers on the home network, but still not link-local addresses', () => {
    const policy = createAddressPolicy({ allowLocal: true });
    assert.doesNotThrow(() => policy.guard('http://192.168.1.20:4534'));
    assert.doesNotThrow(() => policy.guard('http://127.0.0.1:4533'));
    assert.throws(() => policy.guard('http://169.254.169.254'), AddressError);
    assert.throws(() => policy.guard('http://0.0.0.0:4533'), AddressError);
  });

  test('the web app’s default is unchanged', () => {
    assert.throws(() => createAddressPolicy().guard('http://192.168.1.20:4534'), AddressError);
  });
});

describe('window position', () => {
  const state = { x: 100, y: 80, width: 1400, height: 900, maximized: true };

  test('comes back as it was', () => {
    writeFileSync(join(dir, 'window.json'), JSON.stringify(state));
    assert.deepEqual(loadWindowState(dir, () => true), state);
  });

  test('forgets a position that is no longer on any screen', () => {
    writeFileSync(join(dir, 'window.json'), JSON.stringify(state));
    const { x, y, ...rest } = loadWindowState(dir, () => false);
    assert.equal(x, undefined);
    assert.equal(rest.width, 1400);
  });

  test('copes with a missing or damaged file, and keeps the window usable in size', () => {
    assert.equal(loadWindowState(dir, () => true).width, 1280);
    writeFileSync(join(dir, 'window.json'), JSON.stringify({ width: 10, height: 'tall' }));
    assert.equal(loadWindowState(dir, () => true).width, 1280);
    writeFileSync(join(dir, 'window.json'), '{ nope');
    assert.equal(loadWindowState(dir, () => true).height, 820);
  });
});

describe('platform layer', () => {
  test('reads as a browser when there is no desktop bridge', () => {
    assert.equal(platform.desktop, false);
    assert.equal(platform.os, 'web');
    assert.equal(typeof platform.onCommand(() => {}), 'function');
  });
});
