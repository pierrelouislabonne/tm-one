'use strict';
/**
 * Menu bar icons, drawn in code. The menu bar: the app icon's three pills, in the cube's colour
 * for each state. The menu's sessions: a rounded square in that colour. Idle is black (pills) or an
 * outline (square), used as a macOS template image (it follows the light or dark menu bar).
 * The menu's status dots too.
 */
const zlib = require('zlib');

const COLORS = {
  thinking: [0x5B, 0x6C, 0xFF],
  waiting: [0xFF, 0x7A, 0x1A],
  done: [0x2F, 0xD2, 0x7A],
  error: [0xFF, 0x3B, 0x30],
};

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Minimal PNG encoder: 8-bit RGBA, no filtering. */
function png(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp = (v) => Math.min(1, Math.max(0, v));

/** The icon for a state, as a PNG of size × size pixels (36 = 18 pt on a Retina menu bar). */
function cubePng(state, size = 36) {
  const rgb = COLORS[state];
  const half = size / 2 - size * 0.14;
  const radius = size * 0.18;
  const stroke = size * 0.09;
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // signed distance to the rounded square (negative inside)
      const qx = Math.abs(x + 0.5 - size / 2) - (half - radius);
      const qy = Math.abs(y + 0.5 - size / 2) - (half - radius);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const cover = rgb ? clamp(0.5 - d) : clamp(0.5 - (Math.abs(d + stroke / 2) - stroke / 2));
      const i = (y * size + x) * 4;
      const [r, g, b] = rgb || [0, 0, 0];
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = Math.round(cover * 255);
    }
  }
  return png(size, size, rgba);
}

/**
 * The menu bar icon for a state, as a PNG of size × size pixels (36 = 18 pt on a Retina menu bar):
 * the app icon's three pills (build/icon.js), edges on whole pixels so they stay sharp.
 */
function barsPng(state, size = 36) {
  const [r, g, b] = COLORS[state] || [0, 0, 0];
  const h = Math.round(size * 0.72);
  const w = Math.round(h * 0.27);
  const step = Math.round(h * 0.38);  // centre to centre
  const left = Math.round(size / 2 - w / 2);
  const top = Math.round(size / 2 - h / 2);
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let d = Infinity;
      for (const i of [-1, 0, 1]) {
        // signed distance to a vertical pill (a capsule): negative inside
        const cx = left + i * step + w / 2;
        const half = h / 2 - w / 2;
        const qy = Math.max(Math.abs(y + 0.5 - (top + h / 2)) - half, 0);
        d = Math.min(d, Math.hypot(x + 0.5 - cx, qy) - w / 2);
      }
      const i = (y * size + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = Math.round(clamp(0.5 - d) * 255);
    }
  }
  return png(size, size, rgba);
}

const isTemplate = (state) => !COLORS[state];

/** The window's status dots (ui/style.css): the cube is ok, needs attention, or is not there. */
const DOTS = {
  ok: [0x1E, 0x9E, 0x57],
  warn: [0xC2, 0x5A, 0x00],
  off: [0x8A, 0x88, 0x83],
  search: [0x8A, 0x88, 0x83],
};

/**
 * A round dot in the middle of a size × size PNG (32 = a 16 pt menu icon on Retina). `search`:
 * three smaller dots in a triangle, one on top, the window's animation stopped (ui/style.css).
 */
function dotPng(kind, size = 32) {
  const [r, g, b] = DOTS[kind] || DOTS.off;
  const c = size / 2;
  const dots = kind === 'search'
    ? [-90, 30, 150].map((a) => [c + size * 0.28 * Math.cos(a * Math.PI / 180), c + size * 0.28 * Math.sin(a * Math.PI / 180), size * 0.13])
    : [[c, c, size * 0.25]];
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.min(...dots.map(([cx, cy, radius]) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - radius));
      const i = (y * size + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = Math.round(clamp(0.5 - d) * 255);
    }
  }
  return png(size, size, rgba);
}

module.exports = { barsPng, cubePng, dotPng, png, isTemplate, COLORS, DOTS };
