// Audio and artwork are streamed through, so the browser never sees a Navidrome
// URL (which would carry credentials).

import { pipeline } from 'node:stream/promises';
import { readBody, SubsonicError, UpstreamError } from '../core/subsonic.js';

const REQUEST_HEADERS = ['range', 'if-range', 'if-none-match', 'if-modified-since'];
const RESPONSE_HEADERS = [
  'content-type', 'content-length', 'content-range', 'accept-ranges',
  'x-content-duration', 'etag', 'last-modified',
];

// Only media types reach the browser. A server is chosen by whoever logs in, and
// it must not be able to serve a web page from this origin.
export const AUDIO_TYPES = /^(audio\/|application\/ogg|application\/octet-stream|video\/(mp4|webm|ogg))/i;
export const IMAGE_TYPES = /^image\//i;
export const DOWNLOAD_TYPES = /^(audio\/|application\/(zip|x-zip-compressed|octet-stream|ogg))/i;

/** At most `size` callers hold a slot per key; the rest wait their turn. */
export function createGate(size) {
  const queues = new Map();
  return async function enter(key) {
    const queue = queues.get(key) ?? { active: 0, waiting: [] };
    queues.set(key, queue);
    if (queue.active >= size) await new Promise((resolve) => queue.waiting.push(resolve));
    else queue.active += 1;

    return function leave() {
      const next = queue.waiting.shift();
      if (next) return next();
      queue.active -= 1;
      if (!queue.active) queues.delete(key);
    };
  };
}

export async function relay(req, res, client, endpoint, params, { types, cacheControl, attachment = false }) {
  const controller = new AbortController();
  res.on('close', () => controller.abort());

  const headers = {};
  for (const name of REQUEST_HEADERS) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }

  const upstream = await client.open(endpoint, params, { headers, signal: controller.signal });
  const { statusCode } = upstream;
  const type = upstream.headers['content-type'] ?? '';

  if (/json|xml/i.test(type) && !IMAGE_TYPES.test(type)) {
    const text = await readBody(upstream, 64 * 1024);
    let failure;
    try {
      failure = JSON.parse(text)['subsonic-response']?.error;
    } catch {
      failure = undefined;
    }
    if (failure) throw new SubsonicError(failure.code, failure.message);
    throw new UpstreamError('The server did not send media.', { status: statusCode });
  }

  const hasBody = statusCode === 200 || statusCode === 206;
  if (!hasBody && statusCode !== 304 && statusCode !== 416) {
    upstream.resume();
    throw new UpstreamError(`The server answered with HTTP ${statusCode}.`, {
      status: statusCode,
      retryAfter: upstream.headers['retry-after'],
    });
  }
  if (hasBody && !types.test(type)) {
    upstream.destroy();
    throw new UpstreamError('The server sent an unexpected kind of file.');
  }

  res.status(statusCode);
  for (const name of RESPONSE_HEADERS) {
    if (upstream.headers[name]) res.setHeader(name, upstream.headers[name]);
  }
  if (attachment) {
    // Saved by the browser, under the name the server gave it. Never shown as a page.
    const given = upstream.headers['content-disposition'] ?? '';
    res.setHeader('content-disposition', /^attachment/i.test(given) ? given : 'attachment');
  }
  res.setHeader('cache-control', cacheControl);
  res.setHeader('vary', 'cookie');
  res.setHeader('content-security-policy', "sandbox; default-src 'none'");

  try {
    await pipeline(upstream, res);
  } catch (error) {
    // The listener skipping a track is not a failure.
    if (!controller.signal.aborted && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  }
}
