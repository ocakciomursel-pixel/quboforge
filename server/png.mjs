// SPDX-License-Identifier: Apache-2.0
// Minimal PNG encoder on node:zlib (no dependencies): 8-bit RGB or RGBA,
// filter type 0 on every scanline, one zlib-compressed IDAT chunk.

import { deflateSync } from 'node:zlib';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let CRC_TABLE = null;

function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}

/** CRC-32 (ISO 3309 / ITU-T V.42, as used by PNG) of a byte sequence. */
export function crc32(bytes) {
  const table = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([len, typeAndData, crc]);
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Filter one scanline with PNG filter type 0..4 into out (without the type byte). */
function filterRow(type, cur, prev, bpp, out) {
  for (let x = 0; x < cur.length; x++) {
    const a = x >= bpp ? cur[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = prev && x >= bpp ? prev[x - bpp] : 0;
    const pred = type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : type === 4 ? paeth(a, b, c) : 0;
    out[x] = (cur[x] - pred) & 0xff;
  }
  return out;
}

/**
 * Encode pixels as PNG.
 *   width, height  image size
 *   pixels         Uint8Array of width * height * channels bytes, row-major
 *   channels       3 (RGB, default) or 4 (RGBA)
 *   filter         'none' (default) or 'adaptive' (per row the filter 0..4 with the
 *                  smallest sum of absolute residuals, the usual libpng heuristic)
 */
export function encodePng(width, height, pixels, { channels = 3, level = 9, filter = 'none' } = {}) {
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error('png: bad size');
  if (channels !== 3 && channels !== 4) throw new Error('png: channels must be 3 or 4');
  const stride = width * channels;
  if (pixels.length !== stride * height) throw new Error('png: pixel buffer has the wrong length');
  const raw = Buffer.alloc((stride + 1) * height);
  const scratch = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const cur = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    let best = 0;
    let row = cur;
    if (filter === 'adaptive') {
      let bestScore = Infinity;
      for (let type = 0; type <= 4; type++) {
        const out = filterRow(type, cur, prev, channels, scratch[type]);
        let score = 0;
        for (let x = 0; x < stride; x++) score += out[x] < 128 ? out[x] : 256 - out[x];
        if (score < bestScore) {
          bestScore = score;
          best = type;
        }
      }
      row = scratch[best];
    }
    raw[y * (stride + 1)] = best;
    Buffer.from(row.buffer, row.byteOffset, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 4 ? 6 : 2; // colour type: RGBA or RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}

/** Read width, height, bit depth and colour type from a PNG buffer (throws if it is not a PNG). */
export function readPngHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('png: bad signature');
  if (buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('png: IHDR must be the first chunk');
  const crcOk = buf.readUInt32BE(29) === crc32(buf.subarray(12, 29));
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bitDepth: buf[24], colourType: buf[25], crcOk };
}

let TRANSPARENT_TILE = null;

/** A fully transparent 256 x 256 PNG, served when an upstream map tile is unavailable. */
export function transparentTile() {
  if (!TRANSPARENT_TILE) TRANSPARENT_TILE = encodePng(256, 256, new Uint8Array(256 * 256 * 4), { channels: 4 });
  return TRANSPARENT_TILE;
}
