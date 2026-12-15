import { HttpError } from './http-utils.js';

const PAGE_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function securityHeaders(req, res, next) {
  res.set({
    'content-security-policy': PAGE_POLICY,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (req.secure) res.set('strict-transport-security', 'max-age=31536000');
  next();
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const isLoopbackName = (hostname = '') => LOOPBACK.has(hostname) || hostname.endsWith('.localhost');

/**
 * Passwords and session cookies must not cross a network in the clear, so
 * anything that is not this machine has to arrive over HTTPS.
 */
export function requireHttps(req, res, next) {
  if (req.secure || isLoopbackName(req.hostname)) return next();
  const message = 'Coax needs HTTPS when you open it from another device. '
    + 'Put it behind a reverse proxy with a certificate, and set TRUST_PROXY=1. The README shows how.';
  if (req.path.startsWith('/api/')) return next(new HttpError(403, message, { code: 'https-required' }));
  return res.status(403).type('text/plain').send(`${message}\n`);
}

/**
 * A header that other sites cannot add to a request without a CORS preflight,
 * which we never grant. Together with the SameSite cookie this stops forged writes.
 */
export function requireAppRequest(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.get('x-coax') === '1') return next();
  return next(new HttpError(403, 'This request did not come from the app.'));
}
