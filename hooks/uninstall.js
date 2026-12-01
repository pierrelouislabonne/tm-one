'use strict';
/**
 * Removes TM-ONE's files from this computer (installer.js removes the hooks): its folder,
 * ~/.tm-one, and the desktop app's own folder. Firmware backups (~/.tm-one/backups) are kept:
 * they are the only way back to what the board held before TM-ONE.
 *
 * Dependency-free, like the rest of hooks/: it also runs from the copy in ~/.tm-one/app.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

// Everything TM-ONE writes in its folder. Nothing else there is touched, whatever TMONE_DATA_DIR points to.
const DATA_ENTRIES = ['app', 'tools', 'settings.local.json'];
const BACKUPS = 'backups';
const APP_NAME = 'TM-ONE';  // desktop/package.json "productName": Electron names the app's data folder after it

/** True when TM-ONE has left anything in its folder. */
function hasData(dataDir) {
  return [...DATA_ENTRIES, BACKUPS].some((e) => fs.existsSync(path.join(dataDir, e)));
}

/**
 * Deletes what TM-ONE wrote in its folder. Firmware backups are kept where they are or, with
 * `trash` (the Trash folder), moved there: they go when the Trash is emptied, like the app.
 * Returns { kept, trashed }: where the backups now are, if any.
 */
function removeData(dataDir, { trash } = {}) {
  for (const e of DATA_ENTRIES) fs.rmSync(path.join(dataDir, e), { recursive: true, force: true });
  const backups = path.join(dataDir, BACKUPS);
  let kept = null;
  let trashed = null;
  try {
    if (!fs.readdirSync(backups).length) fs.rmdirSync(backups);
    else if (trash && fs.existsSync(trash)) trashed = moveTo(backups, trash, 'TM-ONE firmware backups');
    if (fs.existsSync(backups)) kept = backups;
  } catch { /* none */ }
  try { fs.rmdirSync(dataDir); } catch { /* not empty: backups, or someone else's files */ }
  return { kept, trashed };
}

/** Moves a folder into `dir` under `name`, or `name <date>` when taken. Returns the new path, or null. */
function moveTo(from, dir, name) {
  let to = path.join(dir, name);
  if (fs.existsSync(to)) to = path.join(dir, `${name} ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, (c) => (c === 'T' ? ' ' : '.'))}`);
  try { fs.renameSync(from, to); return to; } catch { return null; }
}

/** The desktop app's own folder (setup progress, preferences), where Electron puts it. */
function appDataDir({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  let base = env.XDG_CONFIG_HOME || path.join(home, '.config');
  if (platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  if (platform === 'win32') base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return path.join(base, APP_NAME);
}

module.exports = { hasData, removeData, appDataDir, DATA_ENTRIES };
