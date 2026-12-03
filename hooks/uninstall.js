'use strict';
/**
 * Removes TM-ONE's files from this computer (installer.js removes the hooks): its folder,
 * ~/.tm-one, and the desktop app's own folders (its data, and its log on macOS). Firmware
 * backups (~/.tm-one/backups, made by firmware/flash.sh --backup) are kept: they are the only
 * way back to what the board held before TM-ONE.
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
 * Deletes what TM-ONE wrote in its folder, except the firmware backups (firmware/flash.sh --backup).
 * Returns where they are, or null when there are none.
 */
function removeData(dataDir) {
  for (const e of DATA_ENTRIES) fs.rmSync(path.join(dataDir, e), { recursive: true, force: true });
  const backups = path.join(dataDir, BACKUPS);
  try { if (!fs.readdirSync(backups).length) fs.rmdirSync(backups); } catch { /* none */ }
  try { fs.rmdirSync(dataDir); } catch { /* not empty: backups, or someone else's files */ }
  return fs.existsSync(backups) ? backups : null;
}

/**
 * The desktop app's own folders, where Electron puts them: its data (setup progress, preferences)
 * and, on macOS, its log (elsewhere the log lives inside the data folder).
 */
function appDirs({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  if (platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', APP_NAME), path.join(home, 'Library', 'Logs', APP_NAME)];
  }
  const base = platform === 'win32'
    ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [path.join(base, APP_NAME)];
}

module.exports = { hasData, removeData, appDirs, DATA_ENTRIES };
