'use strict';
/**
 * The app's log: one line per event worth knowing when the cube doesn't light up (the hub, the
 * cube's USB link, the agents' state changes, Connect). On macOS it is ~/Library/Logs/TM-ONE/tm-one.log,
 * which Console.app shows too. Past `max` bytes, it starts over and the previous one is kept as tm-one.old.log.
 *
 * Writing never throws: a log that can't be written must not stop the app.
 */
const fs = require('fs');
const path = require('path');

const MAX = 1024 * 1024;
const FILE = 'tm-one.log';
const OLD = 'tm-one.old.log';
const STALE = ['hub.log', 'hub.old.log'];  // the names up to 0.2.0, no longer written

/** Returns log(line). `echo`: also prints each line (the app run from a clone). */
function open(dir, { echo = false, max = MAX, now = () => new Date() } = {}) {
  const file = path.join(dir, FILE);
  for (const name of STALE) {
    try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* left there */ }
  }
  let size = 0;
  try {
    fs.mkdirSync(dir, { recursive: true });
    size = fs.statSync(file).size;
  } catch { /* no log yet */ }

  return function log(line) {
    const text = `${now().toISOString()} ${line}\n`;
    const bytes = Buffer.byteLength(text);
    if (echo) process.stdout.write(text);
    try {
      if (size + bytes > max) {
        fs.renameSync(file, path.join(dir, OLD));
        size = 0;
      }
    } catch { /* nothing to rotate */ }
    try {
      fs.appendFileSync(file, text);
      size += bytes;
    } catch { /* not written */ }
  };
}

module.exports = { open };
