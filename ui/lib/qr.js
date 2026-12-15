// A small QR code encoder: byte mode, error correction level M, versions 1 to
// 10 (up to 213 bytes), which is plenty for a web address. Written from the
// ISO 18004 tables so the app needs no library for it.

// Per version at level M: [data codewords per block group..., EC codewords per block].
// Each group is [block count, data codewords in each block].
const VERSIONS = [
  null,
  { ec: 10, groups: [[1, 16]], align: [] },
  { ec: 16, groups: [[1, 28]], align: [6, 18] },
  { ec: 26, groups: [[1, 44]], align: [6, 22] },
  { ec: 18, groups: [[2, 32]], align: [6, 26] },
  { ec: 24, groups: [[2, 43]], align: [6, 30] },
  { ec: 16, groups: [[4, 27]], align: [6, 34] },
  { ec: 18, groups: [[4, 31]], align: [6, 22, 38] },
  { ec: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { ec: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { ec: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
];

const dataCodewords = (v) => VERSIONS[v].groups.reduce((sum, [count, size]) => sum + count * size, 0);
const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

// Arithmetic in GF(256) with the QR polynomial 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const multiply = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function reedSolomon(data, count) {
  let generator = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array(generator.length + 1).fill(0);
    generator.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= multiply(coefficient, EXP[i]);
    });
    generator = next;
  }
  const remainder = new Array(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift();
    remainder.push(0);
    generator.slice(1).forEach((coefficient, j) => {
      remainder[j] ^= multiply(coefficient, factor);
    });
  }
  return remainder;
}

function pickVersion(length) {
  for (let v = 1; v <= 10; v++) {
    const bits = 4 + (v < 10 ? 8 : 16) + length * 8;
    if (bits <= dataCodewords(v) * 8) return v;
  }
  throw new RangeError('That is too long for a QR code here.');
}

function codewordsFor(bytes, version) {
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const capacity = dataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; out.length < dataCodewords(version); pad ^= 0xec ^ 0x11) out.push(pad);

  // Split into blocks, add each block's error correction, then interleave.
  const { groups, ec } = VERSIONS[version];
  const blocks = [];
  let at = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const data = out.slice(at, at + size);
      at += size;
      blocks.push({ data, ec: reedSolomon(data, ec) });
    }
  }
  const result = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.data.length) result.push(b.data[i]);
  for (let i = 0; i < ec; i++) for (const b of blocks) result.push(b.ec[i]);
  return result;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// BCH codes for the format and version information.
function bch(value, generator, bitsOfValue, bitsOfCode) {
  let remainder = value << (bitsOfCode - bitsOfValue);
  const top = (n) => 31 - Math.clz32(n);
  while (remainder !== 0 && top(remainder) >= bitsOfCode - bitsOfValue) {
    remainder ^= generator << (top(remainder) - top(generator));
  }
  return (value << (bitsOfCode - bitsOfValue)) | remainder;
}
const formatBits = (mask) => bch((0b00 << 3) | mask, 0x537, 5, 15) ^ 0x5412; // level M is 00
const versionBits = (version) => bch(version, 0x1f25, 6, 18);

function build(version, codewords, mask) {
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, dark, lock = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark;
    if (lock) fixed[r][c] = true;
  };

  const finder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(top + r, left + c, ring !== 2 && ring !== 4);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  const { align } = VERSIONS[version];
  for (const r of align) {
    for (const c of align) {
      if (fixed[r][c]) continue; // under a finder pattern
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
  }
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  set(size - 8, 8, true); // the always-dark module

  // Reserve the format areas, then the version areas, so data skips them.
  for (let i = 0; i < 9; i++) {
    set(8, i, false);
    set(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    set(8, size - 1 - i, false);
    set(size - 1 - i, 8, false);
  }
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >> i) & 1) === 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), dark);
      set(size - 11 + (i % 3), Math.floor(i / 3), dark);
    }
  }

  // Data runs in two-column strips from the bottom right, zig-zagging up and down.
  const bits = [];
  for (const word of codewords) for (let i = 7; i >= 0; i--) bits.push((word >> i) & 1);
  for (let i = 0; i < REMAINDER_BITS[version]; i++) bits.push(0);
  let index = 0;
  let upwards = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the timing column is skipped
    for (let step = 0; step < size; step++) {
      const r = upwards ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (fixed[r][c]) continue;
        const bit = index < bits.length ? bits[index] === 1 : false;
        index += 1;
        modules[r][c] = MASKS[mask](r, c) ? !bit : bit;
      }
    }
    upwards = !upwards;
  }

  // Format information, written twice.
  const format = formatBits(mask);
  const bit = (i) => ((format >> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(i, 8, bit(i), false);
  set(7, 8, bit(6), false);
  set(8, 8, bit(7), false);
  set(8, 7, bit(8), false);
  for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i), false);
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i), false);
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i), false);
  set(size - 8, 8, true, false);
  return modules;
}

function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const lines = (get) => {
    for (let a = 0; a < size; a++) {
      let run = 1;
      for (let b = 1; b < size; b++) {
        if (get(a, b) === get(a, b - 1)) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
      // 1:1:3:1:1 finder-like patterns with four light modules on a side.
      for (let b = 0; b + 10 < size + 0; b++) {
        const row = [];
        for (let k = 0; k < 11; k++) row.push(get(a, b + k) ? 1 : 0);
        const text = row.join('');
        if (text === '10111010000' || text === '00001011101') score += 40;
      }
    }
  };
  lines((r, c) => modules[r][c]);
  lines((r, c) => modules[c][r]);
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
    }
  }
  const dark = modules.flat().filter(Boolean).length;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

/** The modules of a QR code for `text`, as rows of booleans (true is dark). */
export function qrModules(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  const version = pickVersion(bytes.length);
  const codewords = codewordsFor(bytes, version);
  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const modules = build(version, codewords, mask);
    const score = penalty(modules);
    if (score < bestScore) [best, bestScore] = [modules, score];
  }
  return best;
}

/** An SVG string, with the four-module quiet zone scanners need. */
export function qrSvg(text, { dark = '#000', light = '#fff' } = {}) {
  const modules = qrModules(text);
  const size = modules.length + 8;
  let path = '';
  modules.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) { c += 1; continue; }
      let end = c;
      while (end < row.length && row[end]) end += 1;
      path += `M${c + 4} ${r + 4}h${end - c}v1h-${end - c}z`;
      c = end;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code">`
    + `<rect width="${size}" height="${size}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}
