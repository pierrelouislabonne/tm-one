'use strict';
/**
 * Draws the app icon, build/icon.png (1024 × 1024): a grey rounded square, thick-rimmed, with three
 * light pills standing in it. electron-builder turns it into the .icns. The window's sidebar shows
 * the same drawing as an SVG (ui/index.html, `.app-icon`).
 *
 *   npm run icon
 */
const fs = require('fs');
const path = require('path');
const { png } = require('../lib/icon');

const SIZE = 1024;
const BODY = { x: 100, y: 100, w: 824, h: 824, r: 194 };  // macOS icon grid: 824 px body, 100 px margin
const RIM = 82;
const HOLE = { x: BODY.x + RIM, y: BODY.y + RIM, w: BODY.w - 2 * RIM, h: BODY.h - 2 * RIM, r: BODY.r - RIM };
const PILL = { w: 132, h: 494, gap: 182 };  // gap: centre to centre
const PILLS = [-1, 0, 1].map((i) => ({
  x: SIZE / 2 + i * PILL.gap - PILL.w / 2, y: SIZE / 2 - PILL.h / 2, w: PILL.w, h: PILL.h, r: PILL.w / 2,
}));

const clamp = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Signed distance to a rounded rectangle: negative inside. */
function box(px, py, { x, y, w, h, r }) {
  const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
  const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const RIM_TOP = hex('#5D5D5D');
const RIM_BOTTOM = hex('#535353');
const HOLE_TOP = hex('#3E3E3E');
const HOLE_BOTTOM = hex('#333333');
const PILL_COLOR = hex('#ABABAB');

const along = (py) => clamp((py - BODY.y) / BODY.h);

const rgba = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const px = x + 0.5;
    const py = y + 0.5;
    // Soft shadow under the body.
    const shadow = 0.35 * clamp(1 - Math.max(0, box(px, py - 14, BODY)) / 28);
    let color = [0, 0, 0];
    let alpha = shadow;
    const inBody = clamp(0.5 - box(px, py, BODY));
    if (inBody > 0) {
      const t = along(py);
      const inHole = clamp(0.5 - box(px, py, HOLE));
      const inPill = clamp(0.5 - Math.min(...PILLS.map((p) => box(px, py, p))));
      let c = mix(mix(RIM_TOP, RIM_BOTTOM, t), mix(HOLE_TOP, HOLE_BOTTOM, t), inHole);
      c = mix(c, PILL_COLOR, inPill);
      alpha = inBody + shadow * (1 - inBody);
      color = alpha > 0 ? c.map((v) => (v * inBody) / alpha) : c;  // over a black shadow
    }
    const i = (y * SIZE + x) * 4;
    rgba[i] = Math.round(color[0]);
    rgba[i + 1] = Math.round(color[1]);
    rgba[i + 2] = Math.round(color[2]);
    rgba[i + 3] = Math.round(alpha * 255);
  }
}

fs.writeFileSync(path.join(__dirname, 'icon.png'), png(SIZE, SIZE, rgba));
console.log('build/icon.png');
