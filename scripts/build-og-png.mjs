// SPDX-License-Identifier: Apache-2.0
// Renders the social preview card web/assets/og-card.png (1200 x 630, RGB) with
// nothing but Node built-ins: pixels are drawn in a Uint8Array and encoded by
// server/png.mjs (node:zlib deflate + CRC-32 chunks).
//
//   node scripts/build-og-png.mjs            writes web/assets/og-card.png
//   node scripts/build-og-png.mjs --check    exits 1 if the file is missing or stale
//
// Picture: a dark emerald phase space with simulated-bifurcation trajectories
// x_i(t) splitting into the two inelastic walls at +-1, the pump ramp a(t), and
// the wordmark "o2io · QuboForge" set in a built-in 5 x 9 pixel font.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodePng } from '../server/png.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OG_FILE = path.join(ROOT, 'web', 'assets', 'og-card.png');
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

// 5 x 9 glyphs: rows 0-6 cap/x-height area with the baseline under row 6, rows 7-8 descenders.
const GLYPHS = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  o: ['.....', '.....', '.###.', '#...#', '#...#', '#...#', '.###.', '.....', '.....'],
  i: ['..#..', '.....', '.##..', '..#..', '..#..', '..#..', '.###.', '.....', '.....'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####', '.....', '.....'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.', '.....', '.....'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.', '.....', '.....'],
  '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.', '.....', '.....'],
  '·': ['.....', '.....', '.....', '.##..', '.##..', '.....', '.....', '.....', '.....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#', '.....', '.....'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....', '.....', '.....'],
  u: ['.....', '.....', '#...#', '#...#', '#...#', '#..##', '.##.#', '.....', '.....'],
  b: ['#....', '#....', '#.##.', '##..#', '#...#', '#...#', '####.', '.....', '.....'],
  r: ['.....', '.....', '#.##.', '##..#', '#....', '#....', '#....', '.....', '.....'],
  g: ['.....', '.....', '.####', '#...#', '#...#', '#...#', '.####', '....#', '.###.'],
  e: ['.....', '.....', '.###.', '#...#', '#####', '#....', '.###.', '.....', '.....'],
  q: ['.....', '.....', '.####', '#...#', '#...#', '#...#', '.####', '....#', '....#'],
  a: ['.....', '.....', '.###.', '....#', '.####', '#...#', '.####', '.....', '.....'],
  n: ['.....', '.....', '#.##.', '##..#', '#...#', '#...#', '#...#', '.....', '.....'],
  t: ['.#...', '.#...', '####.', '.#...', '.#...', '.#..#', '..##.', '.....', '.....'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#.#.#', '#.#.#', '.....', '.....'],
  c: ['.....', '.....', '.###.', '#....', '#....', '#...#', '.###.', '.....', '.....'],
  v: ['.....', '.....', '#...#', '#...#', '#...#', '.#.#.', '..#..', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.....', '.##..', '.##..', '.....'],
  s: ['.....', '.....', '.####', '#....', '.###.', '....#', '####.', '.....', '.....'],
  d: ['....#', '....#', '.##.#', '#..##', '#...#', '#...#', '.####', '.....', '.....'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.', '.....', '.....'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.', '.....', '.....'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....', '.....', '.....'],
};

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
  }

  blend(x, y, rgb, alpha) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || !(alpha > 0)) return;
    const a = Math.min(1, alpha);
    const i = (y * this.w + x) * 3;
    for (let c = 0; c < 3; c++) this.px[i + c] = Math.round(this.px[i + c] * (1 - a) + rgb[c] * a);
  }

  rect(x, y, w, h, rgb, alpha = 1) {
    for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(this.h, Math.ceil(y + h)); yy++) {
      for (let xx = Math.max(0, Math.floor(x)); xx < Math.min(this.w, Math.ceil(x + w)); xx++) this.blend(xx, yy, rgb, alpha);
    }
  }

  /** Soft round dot (radius r) used to draw anti-aliased strokes. */
  dot(cx, cy, r, rgb, alpha) {
    for (let yy = Math.floor(cy - r - 1); yy <= Math.ceil(cy + r + 1); yy++) {
      for (let xx = Math.floor(cx - r - 1); xx <= Math.ceil(cx + r + 1); xx++) {
        const d = Math.hypot(xx - cx, yy - cy);
        const cover = Math.max(0, Math.min(1, r + 0.5 - d));
        if (cover > 0) this.blend(xx, yy, rgb, alpha * cover);
      }
    }
  }

  line(x0, y0, x1, y1, r, rgb, alpha) {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(0.6, r * 0.8)));
    for (let k = 0; k <= steps; k++) this.dot(x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps, r, rgb, alpha / Math.max(1, r));
  }

  text(str, x, y, scale, rgb, alpha = 1) {
    let cx = x;
    for (const ch of str) {
      const g = GLYPHS[ch] || GLYPHS[' '];
      for (let row = 0; row < 9; row++) {
        for (let col = 0; col < 5; col++) if (g[row][col] === '#') this.rect(cx + col * scale, y + row * scale, scale, scale, rgb, alpha);
      }
      cx += 6 * scale;
    }
    return cx - x - scale;
  }
}

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Draw the card; returns { width, height, pixels } (RGB). Deterministic. */
export function renderOgCard() {
  const W = OG_WIDTH;
  const H = OG_HEIGHT;
  const cv = new Canvas(W, H);
  const bg0 = hex('#07100c');
  const bg1 = hex('#0f2a20');
  const accent = hex('#52e3a4');
  const amber = hex('#f0b451');
  const ink = hex('#e2ebe5');
  const muted = hex('#94a59b');
  const line = hex('#25302b');
  // Background: vertical gradient with an emerald glow behind the phase space.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = y / (H - 1);
      const glow = Math.exp(-(((x - 900) / 420) ** 2 + ((y - 315) / 260) ** 2));
      const i = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) cv.px[i + c] = Math.round(bg0[c] * (1 - t) + bg1[c] * t + glow * (bg1[c] - bg0[c]) * 1.4);
    }
  }
  // Grid of the phase space.
  const x0 = 700;
  const x1 = 1160;
  const yMid = 315;
  const amp = 210;
  for (let gx = x0; gx <= x1; gx += 40) cv.rect(gx, 70, 1, 490, line, 0.55);
  for (let gy = yMid - amp; gy <= yMid + amp; gy += 42) cv.rect(x0, gy, x1 - x0, 1, line, 0.55);
  cv.rect(x0, yMid - amp, x1 - x0, 2, muted, 0.5); // wall +1
  cv.rect(x0, yMid + amp, x1 - x0, 2, muted, 0.5); // wall -1
  cv.rect(x0, yMid, x1 - x0, 1, muted, 0.35);
  // Bifurcating trajectories.
  const rnd = lcg(2026);
  const N = 44;
  const steps = 220;
  for (let k = 0; k < N; k++) {
    const sign = k % 2 === 0 ? 1 : -1;
    const tSplit = 0.28 + 0.32 * rnd();
    const wobble = 0.08 + 0.1 * rnd();
    const phase = rnd() * Math.PI * 2;
    const freq = 8 + 8 * rnd();
    const final = sign * (0.86 + 0.14 * rnd());
    const colour = sign > 0 ? accent : amber;
    let px = null;
    let py = null;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const split = 1 / (1 + Math.exp(-(t - tSplit) * 14));
      const v = (1 - split) * wobble * Math.sin(phase + freq * t * Math.PI) + split * final;
      const x = x0 + t * (x1 - x0);
      const y = yMid - Math.max(-1, Math.min(1, v)) * amp;
      if (px !== null) cv.line(px, py, x, y, 1.1, colour, 0.42);
      px = x;
      py = y;
    }
    cv.dot(px, py, 4, colour, 0.95);
  }
  // Pump ramp a(t).
  cv.rect(x0, 584, x1 - x0, 3, line, 1);
  cv.rect(x0, 584, (x1 - x0) * 0.82, 3, accent, 0.9);
  // Wordmark and tagline.
  // 16 glyphs x 6 columns x scale 6 = 576 px: the wordmark ends left of the phase space.
  cv.rect(66, 214, 6, 176, accent, 1);
  cv.text('o2io · QuboForge', 92, 220, 6, ink);
  cv.text('quantum.o2io.com.tr', 94, 300, 4, accent, 0.95);
  cv.text('dSB / bSB · qaoa · v5.0.0', 94, 362, 3, muted, 0.95);
  return { width: W, height: H, pixels: cv.px };
}

/** The PNG bytes of the card. */
export function buildOgPng() {
  const { width, height, pixels } = renderOgCard();
  return encodePng(width, height, pixels, { channels: 3, filter: 'adaptive' });
}

async function main() {
  const png = buildOgPng();
  if (process.argv.includes('--check')) {
    let current = null;
    try {
      current = await readFile(OG_FILE);
    } catch {
      /* missing counts as stale */
    }
    if (!current || !current.equals(png)) {
      console.error('web/assets/og-card.png is missing or stale: run node scripts/build-og-png.mjs');
      process.exitCode = 1;
      return;
    }
    console.log('web/assets/og-card.png is up to date');
    return;
  }
  await mkdir(path.dirname(OG_FILE), { recursive: true });
  await writeFile(OG_FILE, png);
  console.log(`wrote web/assets/og-card.png (${OG_WIDTH} x ${OG_HEIGHT}, ${(png.length / 1024).toFixed(1)} KiB)`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}
