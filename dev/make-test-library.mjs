// Builds a small, entirely synthetic music library for development and testing:
// invented artists, generated cover art and short synthesised tracks. It is
// written into a Docker volume that dev/compose.yml mounts into Navidrome.
//
//   node dev/make-test-library.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const VOLUME = 'coax-dev-music';
const IMAGE = 'deluan/navidrome:0.65.0';

// [artist, album, year, genre, format, track titles]
const ALBUMS = [
  ['Vela Harbour', 'Night Tide', 2021, 'Synthwave', 'flac', ['Breakwater', 'Sodium Lights', 'Slack Water', 'The Long Pier', 'Harbour Radio', 'Night Tide', 'Lanterns', 'Ebb']],
  ['Vela Harbour', 'Signal Fires', 2024, 'Synthwave', 'flac', ['First Beacon', 'Headland', 'Semaphore', 'Fog Signal', 'Signal Fires', 'Return Bearing']],
  ['Orrin Vale', 'Paper Orchards', 2017, 'Folk', 'mp3', ['Windfall', 'Ladder Song', 'Cider Year', 'The Grafting', 'Paper Orchards', 'Low Branches', 'Picking Time']],
  ['Orrin Vale', 'Salt Meadow', 2020, 'Folk', 'mp3', ['Marsh Road', 'Curlew', 'Salt Meadow', 'The Sluice', 'Evening Stock']],
  ['Kestrel Array', 'Parallax', 2019, 'Electronic', 'opus', ['Baseline', 'Apparent Motion', 'Arc Second', 'Parallax', 'Foreground Star', 'Triangulate']],
  ['Kestrel Array', 'Dead Reckoning', 2025, 'Electronic', 'flac', ['Heading', 'Speed Over Ground', 'Elapsed', 'Drift Angle', 'Fix']],
  ['The Quiet Municipal', 'Public Works', 2015, 'Post-Rock', 'flac', ['Reservoir', 'Substation', 'Culvert', 'Overpass', 'Water Tower']],
  ['The Quiet Municipal', 'Night Bus', 2018, 'Post-Rock', 'mp3', ['Depot', 'Request Stop', 'Top Deck', 'Terminus']],
  ['Mireille Oduya Trio', 'Blue Hour Sessions', 1998, 'Jazz', 'flac', ['Lamplighter', 'Two for the Stairs', 'Rue Basse', 'Half Past', 'Blue Hour', 'Walking Home']],
  ['Mireille Oduya Trio', 'Second Set', 2001, 'Jazz', 'mp3', ['Count It In', 'Brushes', 'Upright', 'Last Orders']],
  ['Cassini Gardens', 'Glasshouse', 2022, 'Ambient', 'opus', ['Condensation', 'Fern Room', 'Vent', 'Glasshouse', 'Night Heating']],
  ['Cassini Gardens', 'Tidal Memory', 2026, 'Ambient', 'flac', ['Moon Pull', 'Neap', 'Spring Range', 'Memory of Water']],
  ['Dott & Halloway', 'Tape Loop Weather', 2023, 'Lo-Fi', 'mp3', ['Drizzle', 'Kettle', 'Side B', 'Window Seat', 'Rewind', 'Static Rain', 'Socks']],
  ['Dott & Halloway', 'Sunday Index', 2024, 'Lo-Fi', 'mp3', ['A to F', 'G to M', 'N to S', 'T to Z']],
  ['Ferro Bloom', 'Iron Flowers', 2011, 'Electronic', 'flac', ['Rust Petal', 'Filings', 'Magnet School', 'Anneal', 'Iron Flowers']],
  ['Ænne Sólvik', 'Nordlys', 2016, 'Ambient', 'flac', ['Første lys', 'Fjellvann', 'Nordlys', 'Frostrøyk']],
  ['Hollow Coast Choir', 'Lowland Hymns', 1979, 'Folk', 'mp3', ['Gathering', 'The Ferry', 'Harvest Round', 'Parting Glass of Water']],
  ['Neon Cartography', 'Grid North', 2025, 'Synthwave', 'flac', ['Origin', 'Contour', 'Easting', 'Northing', 'Magnetic Variation', 'Grid North', 'Legend', 'Scale Bar', 'Datum']],
  ['Neon Cartography', 'Isobar', 2023, 'Synthwave', 'mp3', ['Low Pressure', 'Front', 'Isobar', 'Clearing']],
  ['Juniper Static', 'Longwave', 2008, 'Post-Rock', 'alac', ['Carrier', 'Skywave', 'Longwave']],
];

// A two-disc album, to exercise disc headings.
const BOXSET = ['Kestrel Array', 'Night Sky Survey', 2022, 'Electronic', [
  ['Plate One', 'Plate Two', 'Plate Three'],
  ['Catalogue A', 'Catalogue B', 'Catalogue C'],
]];

const COVER = 600;
const PALETTES = [
  ['0b1026', '1b3a6b', '00d2e6', 'f2f7ff'], ['1a0b2e', '6b1d5c', 'ff6b9d', 'ffd166'],
  ['f4efe2', 'd9c7a0', '7a4e2d', '2d3a2e'], ['08221c', '14584a', '8de0b4', 'f0ffe8'],
  ['101010', '3a3a3a', 'ff5a1f', 'f5f5f5'], ['e8eef2', '9fb8c8', '24506e', '0e1b28'],
  ['2b0a0a', '7a1f16', 'f2a541', 'fdf0d5'], ['05060a', '131a2e', '7b61ff', '58f0ff'],
];

const hex = (s) => [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

// Four quiet, poster-like designs so a wall of covers doesn't look uniform.
function paintCover(index) {
  const [bg1, bg2, accent, light] = PALETTES[(index * 3) % PALETTES.length].map(hex);
  const style = index % 4;
  const px = Buffer.alloc(COVER * COVER * 3);
  for (let y = 0; y < COVER; y++) {
    for (let x = 0; x < COVER; x++) {
      const u = x / COVER;
      const v = y / COVER;
      let c = mix(bg1, bg2, v);
      if (style === 0) {
        const d = Math.hypot(u - 0.5, v - 0.46);
        if (d < 0.28 && !(v > 0.46 && (v * 38) % 2 < (v - 0.46) * 5)) c = mix(light, accent, (v - 0.18) / 0.56);
        if (v > 0.74) c = (v * 60) % (3 + index % 3) < 0.4 || Math.abs(((u - 0.5) / (v - 0.66)) % 0.5) < 0.018 ? accent : bg1;
      } else if (style === 1) {
        const ring = Math.hypot(u - 0.3, v - 0.72);
        if (ring < 0.85 && Math.floor(ring * 14) % 2 === 0) c = mix(c, accent, 1 - ring);
        if (Math.hypot(u - 0.72, v - 0.26) < 0.11) c = light;
      } else if (style === 2) {
        for (let i = 0; i < 7; i++) {
          const wave = 0.3 + i * 0.09 + Math.sin(u * (5 + index % 4) + i * 0.8) * 0.045;
          if (v > wave) c = mix(i % 2 ? accent : light, bg1, i / 8);
        }
      } else {
        const cell = 5;
        const cx = Math.floor(u * cell);
        const cy = Math.floor(v * cell);
        const fx = u * cell - cx;
        const fy = v * cell - cy;
        const pick = (cx * 7 + cy * 13 + index) % 5;
        if (pick === 0 && Math.hypot(fx - 0.5, fy - 0.5) < 0.38) c = accent;
        if (pick === 1 && fx + fy < 1) c = light;
        if (pick === 2 && Math.hypot(fx, fy) < 1) c = mix(accent, bg2, 0.45);
      }
      px.set(c, (y * COVER + x) * 3);
    }
  }
  return Buffer.concat([Buffer.from(`P6\n${COVER} ${COVER}\n255\n`), px]);
}

// A soft arpeggio over a drone. Each album sits in its own key.
function melody(albumIndex, trackIndex) {
  const root = 110 * 2 ** (((albumIndex * 5) % 12) / 12);
  const steps = [0, 7, 12, 15 + (trackIndex % 2), 19, 12, 10, 7];
  const rate = 3 + (trackIndex % 3);
  const freq = steps.reduceRight(
    (rest, semi, i) => `if(eq(ld(0),${i}),${(root * 2 * 2 ** (semi / 12)).toFixed(2)},${rest})`,
    String(root),
  );
  return `st(0,mod(floor(t*${rate}),${steps.length}));`
    + `0.16*sin(2*PI*t*${freq})*exp(-4*mod(t,1/${rate}))`
    + `+0.07*sin(2*PI*t*${root.toFixed(2)})+0.04*sin(2*PI*t*${(root * 1.5).toFixed(2)})`;
}

const EXT = { flac: 'flac', mp3: 'mp3', opus: 'opus', alac: 'm4a' };
const CODEC = {
  flac: '-c:a flac -sample_fmt s16',
  mp3: '-c:a libmp3lame -b:a 192k',
  opus: '-c:a libopus -b:a 128k -ar 48000',
  alac: '-c:a alac -sample_fmt s16p',
};

const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const work = mkdtempSync(join(tmpdir(), 'coax-library-'));
const script = ['set -e', 'cd /music'];

function addAlbum(index, [artist, album, year, genre, format, titles], disc, discCount) {
  const dir = `${artist}/${album}`.replaceAll('&', 'and');
  if (!disc || disc === 1) {
    mkdirSync(join(work, 'covers'), { recursive: true });
    writeFileSync(join(work, 'covers', `${index}.ppm`), paintCover(index));
    script.push(`mkdir -p ${q(dir)}`, `ffmpeg -nostdin -v error -y -i /work/covers/${index}.ppm ${q(`${dir}/cover.jpg`)}`);
  }
  titles.forEach((title, i) => {
    const seconds = 24 + ((index * 7 + i * 5) % 22);
    const file = `${dir}/${disc ? `${disc}-` : ''}${String(i + 1).padStart(2, '0')} ${title}.${EXT[format]}`;
    const tags = {
      title, artist, album, album_artist: artist, date: year, genre,
      track: `${i + 1}/${titles.length}`,
      ...(disc ? { disc: `${disc}/${discCount}` } : {}),
    };
    const meta = Object.entries(tags).map(([k, v]) => `-metadata ${k}=${q(v)}`).join(' ');
    script.push(
      `ffmpeg -nostdin -v error -y -f lavfi -i ${q(`aevalsrc=exprs='${melody(index, i)}':s=44100:d=${seconds}`)} `
      + `-ac 2 ${CODEC[format]} ${meta} ${q(file)}`,
    );
  });
}

ALBUMS.forEach((album, i) => addAlbum(i, album));
const [artist, name, year, genre, discs] = BOXSET;
discs.forEach((titles, d) => addAlbum(ALBUMS.length, [artist, name, year, genre, 'flac', titles], d + 1, discs.length));

// Three tracks cut from one unbroken tone: any gap between them is audible.
const unbroken = 'Test Signals/Unbroken';
script.push(`mkdir -p ${q(unbroken)}`);
[0, 1, 2].forEach((i) => {
  script.push(
    `ffmpeg -nostdin -v error -y -f lavfi -i ${q(`aevalsrc=exprs='0.2*sin(2*PI*330*(t+${i * 8}))':s=44100:d=8`)} `
    + `-ac 2 -c:a flac -sample_fmt s16 -metadata title=${q(`Part ${i + 1}`)} -metadata artist='Test Signals' `
    + `-metadata album='Unbroken' -metadata album_artist='Test Signals' -metadata genre='Test' -metadata date=2026 `
    + `-metadata track=${i + 1}/3 ${q(`${unbroken}/0${i + 1} Part ${i + 1}.flac`)}`,
  );
});

writeFileSync(join(work, 'generate.sh'), `${script.join('\n')}\n`);

try {
  execFileSync('docker', ['volume', 'create', VOLUME], { stdio: 'ignore' });
  execFileSync('docker', [
    'run', '--rm', '-v', `${VOLUME}:/music`, '-v', `${work}:/work:ro`,
    '--entrypoint', 'sh', IMAGE, '/work/generate.sh',
  ], { stdio: 'inherit' });
  console.log(`Test library written to the "${VOLUME}" volume.`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
