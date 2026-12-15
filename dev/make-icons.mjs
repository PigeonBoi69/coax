// Draws the app icons (the Coax connector mark) as PNGs, without any image
// library. Run after changing the design:  node dev/make-icons.mjs

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const OUT = fileURLToPath(new URL('../ui/icons/', import.meta.url));
const BACKGROUND = [12, 13, 16];
const COLOUR = [60, 200, 220];
const SAMPLES = 3;

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** The mark on a 32-unit square, as drawn in ui/icon.svg. Returns [r,g,b] or null. */
function mark(x, y) {
  const d = Math.hypot(x - 16, y - 16);
  const colour = COLOUR;
  if (Math.abs(d - 10) <= 1.1) return colour;
  if (Math.abs(d - 5) <= 1) return mix(BACKGROUND, colour, 0.6);
  if (d <= 2.2) return colour;
  const stud = (from) => x >= from && x <= from + 4 && y >= 14.4 && y <= 17.6;
  return stud(2.4) || stud(25.6) ? colour : null;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/**
 * @param {number} size
 * @param {{scale: number, corner: number}} style  `scale` shrinks the mark for
 *   icons the system crops; `corner` is the radius as a share of the size.
 */
function png(size, { scale, corner }) {
  const rows = Buffer.alloc((size * 4 + 1) * size);
  const radius = corner * size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const total = [0, 0, 0, 0];
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = px + (sx + 0.5) / SAMPLES;
          const y = py + (sy + 0.5) / SAMPLES;
          const dx = Math.max(radius - x, x - (size - radius), 0);
          const dy = Math.max(radius - y, y - (size - radius), 0);
          if (Math.hypot(dx, dy) > radius) continue;
          const u = ((x / size - 0.5) / scale + 0.5) * 32;
          const v = ((y / size - 0.5) / scale + 0.5) * 32;
          const colour = mark(u, v) ?? BACKGROUND;
          for (let i = 0; i < 3; i++) total[i] += colour[i];
          total[3] += 1;
        }
      }
      const at = py * (size * 4 + 1) + 1 + px * 4;
      for (let i = 0; i < 3; i++) rows[at + i] = total[3] ? Math.round(total[i] / total[3]) : 0;
      rows[at + 3] = Math.round((total[3] / SAMPLES ** 2) * 255);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync(`${OUT}icon-192.png`, png(192, { scale: 0.92, corner: 0.22 }));
writeFileSync(`${OUT}icon-512.png`, png(512, { scale: 0.92, corner: 0.22 }));
writeFileSync(`${OUT}maskable-512.png`, png(512, { scale: 0.72, corner: 0 }));
writeFileSync(`${OUT}apple-touch-icon.png`, png(180, { scale: 0.82, corner: 0 }));
console.log(`Icons written to ${OUT}`);
