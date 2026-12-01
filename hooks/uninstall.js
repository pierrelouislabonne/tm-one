'use strict';
/**
 * Removes what TM-ONE put on this computer beyond the hooks (installer.js removes those):
 * the Claude Code and Codex plugins and their marketplace, the local hub, and TM-ONE's files.
 *
 * Plugins are removed with each tool's own command line (`claude plugin uninstall`,
 * `codex plugin remove`), never by editing its files. When it can't be found, the user is
 * told what to do instead. Firmware backups (~/.tm-one/backups) are kept: they are the only
 * way back to what the board held before TM-ONE.
 *
 * Dependency-free, like the rest of hooks/: it also runs from the copy in ~/.tm-one/app.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const MARKETPLACE = 'tm-one';  // the name in .claude-plugin/marketplace.json and .agents/plugins/marketplace.json
const ours = (id) => id.startsWith('tm-one@');
// Everything TM-ONE writes in its folder. Nothing else there is touched, whatever TMONE_DATA_DIR points to.
const DATA_ENTRIES = ['app', 'tools', 'hub.log', 'hub.pid', 'simulator.log', 'simulator.pid', 'settings.local.json'];
const BACKUPS = 'backups';
// desktop/package.json: Electron names the app's data folder after its productName (its name, before 0.1.0 was packaged).
const APP_NAMES = ['TM-ONE', 'tm-one-desktop'];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; }
}
function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

// ---------------------------------------------------------------- plugins
/** Claude Code: the TM-ONE plugins it has installed or enabled, and whether it knows the TM-ONE marketplace. */
function claudePlugins(dir) {
  const settings = readJson(path.join(dir, 'settings.json'));
  const installed = readJson(path.join(dir, 'plugins', 'installed_plugins.json'));
  const known = readJson(path.join(dir, 'plugins', 'known_marketplaces.json'));
  const ids = new Set([...Object.keys(settings.enabledPlugins || {}), ...Object.keys(installed.plugins || {})].filter(ours));
  return { ids: [...ids], marketplace: Object.prototype.hasOwnProperty.call(known, MARKETPLACE) };
}

/** Codex: [plugins."tm-one@…"] and [marketplaces.tm-one] in config.toml. */
function codexPlugins(dir) {
  const ids = new Set();
  let marketplace = false;
  for (const raw of readText(path.join(dir, 'config.toml')).split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^\[plugins\."(tm-one@[^"]+)"\]$/.exec(line);
    if (m) ids.add(m[1]);
    if (line === `[marketplaces.${MARKETPLACE}]` || line === `[marketplaces."${MARKETPLACE}"]`) marketplace = true;
  }
  return { ids: [...ids], marketplace };
}

/** Where a tool's command line may live beyond PATH: an app opened from the Dock only gets a short PATH. */
function places(name, home) {
  const dirs = [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  if (name === 'claude') return [...dirs, path.join(home, '.claude', 'local')].map((d) => path.join(d, name));
  // The Codex app ships inside the ChatGPT app, with its command line.
  return [...dirs.map((d) => path.join(d, name)), '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'];
}

function findCli(name, { home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const exts = platform === 'win32' ? ['.exe'] : [''];
  const fromPath = String(env.PATH || '').split(path.delimiter).filter(Boolean).flatMap((d) => exts.map((x) => path.join(d, name + x)));
  const all = platform === 'win32' ? fromPath : [...fromPath, ...places(name, home)];
  return all.find((f) => {
    try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; }
  }) || null;
}

/** Runs a tool's command line. Its own folder goes first in PATH: an npm install needs the node beside it. */
function runCli(bin, args, env = process.env) {
  const PATH = [path.dirname(bin), env.PATH].filter(Boolean).join(path.delimiter);
  return execFileSync(bin, args, { env: { ...env, PATH }, encoding: 'utf8', timeout: 60e3, stdio: ['ignore', 'pipe', 'pipe'] });
}

const TOOLS = {
  claude: {
    name: 'Claude Code',
    plugin: (id) => ['plugin', 'uninstall', id],
    byHand: 'in Claude Code, /plugins › TM-ONE › Uninstall',
  },
  codex: {
    name: 'Codex',
    plugin: (id) => ['plugin', 'remove', id],
    byHand: 'in Codex, Plugins › TM-ONE › Uninstall',
  },
};

/** The commands that remove one tool's TM-ONE plugins, then its TM-ONE marketplace. */
function pluginSteps(tool, found) {
  return [
    ...found.ids.map((id) => ({ what: `plugin ${id}`, args: TOOLS[tool].plugin(id) })),
    ...(found.marketplace ? [{ what: `marketplace ${MARKETPLACE}`, args: ['plugin', 'marketplace', 'remove', MARKETPLACE] }] : []),
  ];
}

/**
 * Removes them. Returns { done: ['plugin tm-one@tm-one', …], byHand: '…' | null }.
 * find(tool) → the command line's path or null · exec(bin, args) throws when the command fails.
 */
function removePlugins(tool, found, { find, exec }) {
  const steps = pluginSteps(tool, found);
  const done = [];
  if (!steps.length) return { done, byHand: null };
  const bin = find(tool);
  if (!bin) return { done, byHand: `${TOOLS[tool].byHand} (its command line was not found)` };
  for (const step of steps) {
    try {
      exec(bin, step.args);
      done.push(step.what);
    } catch (e) {
      const why = String((e && (e.stderr || e.message)) || e).trim().split('\n').pop();
      return { done, byHand: `${TOOLS[tool].byHand} (${step.what}: ${why})` };
    }
  }
  return { done, byHand: null };
}

// ---------------------------------------------------------------- local hub
function commandOf(pid) {
  if (process.platform === 'win32') return '';
  try { return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }); } catch { return ''; }
}

/**
 * Stops the local hub, if it is running. Returns its pid, or 0.
 * A pid file may be stale and its number taken by another program since: only a hub is stopped.
 */
function stopHub(dataDir, { kill = process.kill, command = commandOf } = {}) {
  for (const name of ['hub.pid', 'simulator.pid']) {  // simulator.pid: versions before the rename to hub/
    const pid = Number(readText(path.join(dataDir, name)).trim());
    if (!Number.isInteger(pid) || pid <= 0 || !/server\.js/.test(command(pid))) continue;
    try { kill(pid, 'SIGTERM'); return pid; } catch { /* already gone */ }
  }
  return 0;
}

// ---------------------------------------------------------------- files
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

/** The desktop app's own folders (setup progress, preferences), where Electron puts them. */
function appDataDirs({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  let base = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'));
  if (platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  if (platform === 'win32') base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return APP_NAMES.map((name) => path.join(base, name));
}

module.exports = {
  claudePlugins, codexPlugins, findCli, runCli, pluginSteps, removePlugins,
  stopHub, hasData, removeData, appDataDirs, TOOLS, MARKETPLACE, DATA_ENTRIES,
};
