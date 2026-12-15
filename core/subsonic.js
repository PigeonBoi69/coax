// A small Subsonic/OpenSubsonic client built on node:http, so responses can be
// streamed straight through and every connection goes through the address policy.

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { API_VERSION, CLIENT_NAME, USER_AGENT } from './app-info.js';
import { AddressError, parseServerUrl } from './address-policy.js';

const RESPONSE_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

/** The server answered, and said no. `code` is the Subsonic error code. */
export class SubsonicError extends Error {
  constructor(code, message) {
    super(message || `Server error ${code}`);
    this.name = 'SubsonicError';
    this.code = code;
  }

  get isAuthFailure() {
    return this.code === 40 || this.code === 44;
  }
}

/** The server could not be reached, or did not answer like a Subsonic server. */
export class UpstreamError extends Error {
  constructor(message, { status = 0, retryAfter = '', cause } = {}) {
    super(message, { cause });
    this.name = 'UpstreamError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/**
 * Turns a password into the salted token Subsonic accepts, so the password
 * itself never needs to be kept.
 */
export function tokenFromPassword(password, salt = randomBytes(12).toString('hex')) {
  return { salt, token: createHash('md5').update(password + salt, 'utf8').digest('hex') };
}

function send(url, { method = 'GET', headers = {}, body, signal, lookup }) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method,
      lookup,
      signal,
      headers: { 'user-agent': USER_AGENT, ...headers },
    });
    const timer = setTimeout(() => {
      request.destroy(new UpstreamError('The server took too long to answer.'));
    }, RESPONSE_TIMEOUT_MS);
    request.on('response', (response) => {
      clearTimeout(timer);
      resolve(response);
    });
    request.on('error', (error) => {
      clearTimeout(timer);
      if (error instanceof AddressError || error instanceof UpstreamError) return reject(error);
      return reject(new UpstreamError('Could not connect to the server.', { cause: error }));
    });
    request.end(body);
  });
}

export async function readBody(response, limit = MAX_JSON_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) {
      response.destroy();
      throw new UpstreamError('The server sent an unexpectedly large response.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function unwrap(text, status) {
  let parsed;
  try {
    parsed = JSON.parse(text)['subsonic-response'];
  } catch {
    parsed = undefined;
  }
  if (!parsed) {
    throw new UpstreamError('That address did not answer like a Navidrome server.', { status });
  }
  if (parsed.status !== 'ok') {
    throw new SubsonicError(parsed.error?.code ?? 0, parsed.error?.message);
  }
  return parsed;
}

/**
 * Checks that a server is there, following redirects one hop at a time and
 * before any credential is sent. Returns the address to use from then on.
 */
export async function discover(input, policy) {
  let base = parseServerUrl(input);
  for (let hop = 0; hop < 4; hop++) {
    const url = new URL(`${base}/rest/getOpenSubsonicExtensions?f=json&v=${API_VERSION}&c=${CLIENT_NAME}`);
    const response = await send(url, { lookup: policy.guard(base) });
    const { statusCode, headers } = response;

    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      response.resume();
      const next = new URL(headers.location, url);
      const marker = next.pathname.indexOf('/rest/');
      const path = marker >= 0 ? next.pathname.slice(0, marker) : next.pathname;
      base = parseServerUrl(`${next.origin}${path}`);
      continue;
    }

    const body = unwrap(await readBody(response, 256 * 1024), statusCode);
    const extensions = Object.fromEntries(
      (body.openSubsonicExtensions ?? []).map((entry) => [entry.name, entry.versions]),
    );
    return { baseUrl: base, type: body.type ?? '', serverVersion: body.serverVersion ?? '', extensions };
  }
  throw new UpstreamError('The server redirected too many times.');
}

export class Navidrome {
  /**
   * @param {object} options
   * @param {string} options.baseUrl
   * @param {{apiKey: string} | {username: string, salt: string, token: string}} options.auth
   * @param {object} options.policy  from createAddressPolicy()
   * @param {object} [options.extensions]  as returned by discover()
   */
  constructor({ baseUrl, auth, policy, extensions = {} }) {
    this.baseUrl = baseUrl;
    this.auth = auth;
    this.policy = policy;
    this.extensions = extensions;
  }

  supports(extension) {
    return Object.hasOwn(this.extensions, extension);
  }

  query(params = {}) {
    const query = new URLSearchParams({ v: API_VERSION, c: CLIENT_NAME, f: 'json' });
    if (this.auth.apiKey) {
      query.set('apiKey', this.auth.apiKey);
    } else {
      query.set('u', this.auth.username);
      query.set('t', this.auth.token);
      query.set('s', this.auth.salt);
    }
    for (const [key, value] of Object.entries(params)) {
      for (const item of [value].flat()) {
        if (item !== undefined && item !== null && item !== '') query.append(key, String(item));
      }
    }
    return query;
  }

  /** Raw response, for audio and artwork. The caller consumes or destroys it. */
  open(endpoint, params, { headers, signal } = {}) {
    const url = new URL(`${this.baseUrl}/rest/${endpoint}?${this.query(params)}`);
    return send(url, { headers, signal, lookup: this.policy.guard(this.baseUrl) });
  }

  async #fetchJson(endpoint, params) {
    const lookup = this.policy.guard(this.baseUrl);
    const query = this.query(params);
    // A form body keeps credentials out of the server's access logs and has no
    // URL length limit, but only servers that advertise formPost accept it.
    const usePost = this.supports('formPost');
    const url = new URL(`${this.baseUrl}/rest/${endpoint}${usePost ? '' : `?${query}`}`);
    const response = await send(url, {
      lookup,
      method: usePost ? 'POST' : 'GET',
      body: usePost ? query.toString() : undefined,
      headers: usePost ? { 'content-type': 'application/x-www-form-urlencoded' } : {},
    });

    const { statusCode } = response;
    if (statusCode >= 300) {
      response.resume();
      throw new UpstreamError(
        statusCode < 400
          ? 'The server has moved. Log in again with its new address.'
          : `The server answered with HTTP ${statusCode}.`,
        { status: statusCode, retryAfter: response.headers['retry-after'] },
      );
    }
    return { body: unwrap(await readBody(response), statusCode), headers: response.headers };
  }

  async call(endpoint, params) {
    return (await this.#fetchJson(endpoint, params)).body;
  }

  /** For getTranscodeDecision: parameters in the URL, a JSON document as the body. */
  async callJson(endpoint, params, document) {
    const url = new URL(`${this.baseUrl}/rest/${endpoint}?${this.query(params)}`);
    const response = await send(url, {
      lookup: this.policy.guard(this.baseUrl),
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(document),
    });
    const { statusCode } = response;
    if (statusCode >= 300) {
      response.resume();
      throw new UpstreamError(`The server answered with HTTP ${statusCode}.`, {
        status: statusCode,
        retryAfter: response.headers['retry-after'],
      });
    }
    return unwrap(await readBody(response), statusCode);
  }

  /** Like call(), but also returns the total that list endpoints put in a header. */
  async callWithTotal(endpoint, params) {
    const { body, headers } = await this.#fetchJson(endpoint, params);
    return { body, total: headers['x-total-count'] };
  }
}
