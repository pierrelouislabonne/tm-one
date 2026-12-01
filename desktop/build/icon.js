'use strict';
/**
 * Draws the app icon, build/icon.png (1024 × 1024): the cube from the front, "Signal" finish,
 * glowing green between its slats. electron-builder turns it into the .icns.
 *
 *   npm run icon
 */
const fs = require('fs');
const path = require('path');
const { png } = require('../lib/icon');

const SIZE = 1024;
const BODY = { x: 100, y: 100, w: 824, h: 824, r: 185 };  // macOS icon grid: 824 px body, 100 px margin
const WINDOW = { x: 174, y: 174, w: 676, h: 676, r: 14 };
const SLATS = 15;

const clamp = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Signed distance to a rounded rectangle: negative inside. */
function box(px, py, { x, y, w, h, r }) {
  const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
  const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const TOP = hex('#FFD323');
const MID = hex('#F2C200');
const SIDE = hex('#CF9F00');
const SLAT = hex('#1E1E20');
const SLAT_HI = hex('#3C3C3F');
const GLOW_IN = hex('#B8F7D1');
const GLOW = hex('#12B85E');
const DARK = hex('#0A0A0B');

function body(py) {
  const t = (py - BODY.y) / BODY.h;
  return t < 0.55 ? mix(TOP, MID, t / 0.55) : mix(MID, SIDE, (t - 0.55) / 0.45);
}

/** The window: green light seen between dark slats, darker towards the edges. */
function windowColor(px, py) {
  const u = (px - WINDOW.x) / WINDOW.w;
  const v = (py - WINDOW.y) / WINDOW.h;
  const r = Math.hypot((u - 0.5) / 0.75, (v - 0.55) / 0.85) * 2;
  const light = r < 0.55 ? mix(GLOW_IN, GLOW, r / 0.55) : mix(GLOW, DARK, clamp((r - 0.55) / 0.45));
  const f = (u * SLATS) % 1;  // position across one slat period
  let c;
  if (f < 0.04) c = SLAT_HI;
  else if (f < 0.62) c = SLAT;
  else c = light;
  return mix(c, [0, 0, 0], 0.45 * clamp(1 - v / 0.14));  // shade under the top edge
}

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
      const inWindow = clamp(0.5 - box(px, py, WINDOW));
      const c = inWindow > 0 ? mix(body(py), windowColor(px, py), inWindow) : body(py);
      color = c;
      alpha = inBody + shadow * (1 - inBody);
      if (alpha > 0) color = c.map((v) => (v * inBody) / alpha);  // over a black shadow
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
