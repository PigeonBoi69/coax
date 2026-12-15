import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { browser, startCoax } from './helpers.js';

let coax;
before(async () => { coax = await startCoax(); });
after(() => coax.stop());

// A module the server cannot deliver leaves a blank page, so walk every import
// from the page down, through the real server and its routes.
test('every file the interface loads is served', async () => {
  const visitor = browser(coax.port);
  const seen = new Set();
  const queue = ['/index.html'];

  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const response = await visitor.request(path);
    assert.equal(response.status, 200, `${path} is not served`);

    const text = response.buffer.toString('utf8');
    const pattern = path.endsWith('.js') ? /(?:from|import)\s+'(\.[^']+)'/g
      : path.endsWith('.css') ? /url\('([^']+)'\)/g
        : path.endsWith('.html') ? /(?:src|href)="([^"#:]+)"/g
          : null;
    for (const [, reference] of pattern ? text.matchAll(pattern) : []) {
      queue.push(new URL(reference, `http://coax${path}`).pathname);
    }
  }
  assert.ok(seen.size > 30, `only ${seen.size} files were found`);
});
