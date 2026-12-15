import { gzip } from 'node:zlib';
import { promisify } from 'node:util';

const compress = promisify(gzip);

export const SESSION_COOKIE = 'coax_session';

export function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });

export function setSessionCookie(req, res, token, days) {
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(req), maxAge: days * 86_400_000 });
}

export function clearSessionCookie(req, res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions(req));
}

/** An error whose message is meant for the person using the app. */
export class HttpError extends Error {
  constructor(status, message, { code = 'error', retryAfter } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// Track lists run to tens of megabytes on big libraries and shrink about tenfold.
export async function sendJson(req, res, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  if (body.length > 2048 && req.acceptsEncodings('gzip')) {
    res.setHeader('content-encoding', 'gzip');
    res.setHeader('vary', 'accept-encoding');
    return res.end(await compress(body, { level: 4 }));
  }
  return res.end(body);
}
