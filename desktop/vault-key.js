// The key that protects saved Navidrome credentials, kept by the operating
// system. Electron's safeStorage uses the macOS Keychain and Windows DPAPI, so
// the key file on disk is useless on any other computer or account.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {string} dataDir
 * @param {Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>} safeStorage
 * @returns {Promise<string>} a secret for createVault, or '' to let it keep its own key file
 */
export async function readVaultKey(dataDir, safeStorage) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return '';
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'secret.key.enc');
  const write = async (key) => writeFileSync(file, await safeStorage.encryptStringAsync(key), { mode: 0o600 });

  let stored = null;
  try {
    stored = readFileSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (stored) {
    // A file that will not decrypt is not replaced: that would orphan every
    // saved login without saying so.
    let opened;
    try {
      opened = await safeStorage.decryptStringAsync(stored);
    } catch {
      throw new Error('The saved sign-in key could not be unlocked by this account. Remove secret.key.enc from the app data folder to start fresh.');
    }
    if (opened.shouldReEncrypt) await write(opened.result);
    return opened.result;
  }

  const key = randomBytes(32).toString('base64');
  await write(key);
  return key;
}
