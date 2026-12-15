// Internet radio. Stations are chosen by id from the person's own Navidrome, and
// this server fetches the stream for them: a browser cannot play plain-HTTP
// streams on an HTTPS page, and the address of a station is not to be trusted
// to point only at the public internet. Every hop goes through the same address
// policy as Navidrome itself, so a station cannot be used to reach the local
// network from a server that does not allow it.

import http from 'node:http';
import https from 'node:https';
import { parseServerUrl } from '../core/address-policy.js';

const MAX_HOPS = 4;
const CONNECT_MS = 10_000;

/** Opens a stream, following redirects safely. Resolves to the final response. */
export function openStation(input, policy, { signal } = {}) {
  const attempt = (target, hop) => new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(target);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('That is not a web address.');
      if (url.username || url.password) throw new Error('Addresses with a password in them are not used.');
      // Throws if the address is not allowed.
      var lookup = policy.guard(parseServerUrl(`${url.protocol}//${url.host}`)); // eslint-disable-line no-var
    } catch (error) {
      reject(error);
      return;
    }
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, {
      lookup,
      signal,
      timeout: CONNECT_MS,
      headers: { 'user-agent': 'Coax', accept: '*/*', 'icy-metadata': '0' },
    }, (response) => {
      const { statusCode, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.resume();
        if (hop >= MAX_HOPS) reject(new Error('The station redirected too many times.'));
        else resolve(attempt(new URL(headers.location, url).href, hop + 1));
        return;
      }
      resolve(response);
    });
    request.on('timeout', () => request.destroy(new Error('The station did not answer.')));
    request.on('error', reject);
    request.end();
  });
  return attempt(input, 0);
}

/** What is safe to say about the stream's type. */
export function audioType(contentType = '') {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (/^audio\//.test(type) || type === 'application/ogg') return type;
  // Some stations say nothing useful or "application/octet-stream".
  return 'audio/mpeg';
}
