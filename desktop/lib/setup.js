'use strict';
/**
 * Remembers how far the first-run setup went, in a small file in the app's data folder.
 *
 *   done   the setup was finished (or skipped) once
 *   cube   a cube was seen lit on this computer
 *
 * The window opens on the setup while `done` is false. After a setup done without a cube, it
 * opens again on the cube step the first time a cube answers: the moment someone first plugs it in.
 */
const fs = require('fs');
const path = require('path');

const KEYS = ['done', 'cube'];

function load(file) {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* first run */ }
  return { done: saved.done === true, cube: saved.cube === true };
}

/** Applies the boolean fields of `patch` and writes the file. Still returns the result if writing fails. */
function save(file, current, patch) {
  const next = { ...current };
  for (const k of KEYS) if (patch && typeof patch[k] === 'boolean') next[k] = patch[k];
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  } catch { /* kept for this run only */ }
  return next;
}

/** What the window should open: 'all' (first run), 'cube' (a first cube after a setup without one), or null. */
function pending(progress, cubeReady) {
  if (!progress.done) return 'all';
  if (!progress.cube && cubeReady) return 'cube';
  return null;
}

module.exports = { load, save, pending };
