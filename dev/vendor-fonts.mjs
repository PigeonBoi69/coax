// Copies the two typefaces (and their licences) out of node_modules into ui/, so
// the app never fetches anything from a font service. The copies are committed;
// run this only to update them.

import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}/ui/fonts`;
mkdirSync(out, { recursive: true });

const FONTS = { 'jetbrains-mono': [400, 600], rajdhani: [500, 600, 700] };

for (const [family, weights] of Object.entries(FONTS)) {
  const source = `${root}/node_modules/@fontsource/${family}`;
  copyFileSync(`${source}/LICENSE`, `${out}/${family}-LICENSE.txt`);
  for (const weight of weights) {
    for (const subset of ['latin', 'latin-ext']) {
      const file = `${family}-${subset}-${weight}-normal.woff2`;
      copyFileSync(`${source}/files/${file}`, `${out}/${file}`);
    }
  }
}
console.log(`Fonts copied to ${out}`);
