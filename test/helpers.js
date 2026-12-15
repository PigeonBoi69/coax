import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';

export async function startCoax(env = {}, options, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'coax-test-'));
  const coax = createApp({ ...loadConfig({ DATA_DIR: dataDir, ...env }), ...extra }, options);
  const server = coax.app.listen(0, '127.0.0.1');
  coax.attach(server);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    ...coax,
    dataDir,
    port: server.address().port,
    async stop({ keepData = false } = {}) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      coax.close();
      if (!keepData) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** One person's browser: keeps its own cookie. Uses node:http so Host can be set. */
export function browser(port, { host = `localhost:${port}`, headers: defaults = {} } = {}) {
  let cookie = '';

  function request(path, { method = 'GET', body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          host,
          'x-coax': '1',
          ...(cookie ? { cookie } : {}),
          ...(payload ? { 'content-type': 'application/json' } : {}),
          ...defaults,
          ...headers,
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const set = res.headers['set-cookie']?.[0];
          if (set) cookie = set.split(';')[0];
          const buffer = Buffer.concat(chunks);
          let json;
          try {
            json = JSON.parse(buffer.toString('utf8'));
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, json });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  return {
    request,
    login: (body) => request('/api/login', { method: 'POST', body }),
    post: (path, body = {}) => request(path, { method: 'POST', body }),
    get cookie() { return cookie; },
    set cookie(value) { cookie = value; },
  };
}
