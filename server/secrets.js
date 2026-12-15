// Navidrome credentials are encrypted before they reach the database.
//
// The key comes from SECRET_KEY, or is generated once into the data volume. The
// second is convenient, but whoever can copy the volume then has both halves;
// set SECRET_KEY to keep them apart.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function readOrCreateKey(dataDir) {
  const file = join(dataDir, 'secret.key');
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(file, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return readFileSync(file, 'utf8').trim();
}

export function createVault({ secretKey, dataDir }) {
  if (secretKey && secretKey.length < 32) {
    throw new Error('SECRET_KEY must be at least 32 characters. Generate one with: openssl rand -base64 32');
  }
  const material = secretKey || readOrCreateKey(dataDir);
  const key = Buffer.from(hkdfSync('sha256', material, 'coax', 'credentials', 32));

  return {
    /** `context` ties the ciphertext to its owner, so rows cannot be swapped. */
    seal(value, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context));
      const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },

    open(sealed, context) {
      const raw = Buffer.from(sealed, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    },
  };
}
