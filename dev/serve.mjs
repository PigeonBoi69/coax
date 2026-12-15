// Runs Coax against the throwaway Navidrome from dev/compose.yml.
//
//   node dev/serve.mjs            then open http://localhost:8787
//
// The database goes on the local disk: SQLite does not work reliably on a
// network share, which is where a checkout sometimes lives.

import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NAVIDROME_URL ??= 'http://127.0.0.1:4533';
process.env.DATA_DIR ??= join(tmpdir(), 'coax-dev-data');
process.env.HOST ??= '127.0.0.1';

await import('../server/index.js');
