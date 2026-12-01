'use strict';
/**
 * Finds Claude Code and Codex on this computer, tells whether they reach TM-ONE, and connects them.
 *
 * "Connected" means the TM-ONE hooks are in the tool's user configuration. Project-level hooks
 * (--project) are not looked at.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const core = require('./core');

const installer = core.load('hooks/installer');
const config = core.load('src/config');

const TOOLS = [
  { id: 'claude', name: 'Claude Code', file: 'settings.json' },
  { id: 'codex', name: 'Codex', file: 'hooks.json' },
];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function hasTmOneHooks(settings) {
  return Object.values((settings && settings.hooks) || {})
    .some((groups) => (groups || []).some((g) => (g.hooks || []).some(installer.isTmOne)));
}

/** [{ id, name, installed, hooks }] for Claude Code and Codex. */
function detect({ home, env } = {}) {
  const dirs = config.toolDirs({ ...(home ? { home } : {}), ...(env ? { env } : {}) });
  return TOOLS.map(({ id, name, file }) => ({
    id,
    name,
    installed: fs.existsSync(dirs[id]),
    hooks: hasTmOneHooks(readJson(path.join(dirs[id], file))),
  }));
}

/**
 * Counts agent processes from a process list, one executable path or name per line.
 * Each Claude Code session (terminal, VS Code, desktop app) runs its own `claude` process.
 * Codex runs one `codex` process per CLI session, and one for its desktop app.
 * Case matters: the Claude desktop app itself is `Claude`, not a Claude Code session.
 */
function countRunning(list) {
  const counts = { claude: 0, codex: 0 };
  for (const line of String(list || '').split(/\r?\n/)) {
    const name = line.trim().split(/[\\/]/).pop().replace(/^"|"$/g, '').replace(/\.exe$/i, '');
    if (name in counts) counts[name] += 1;
  }
  return counts;
}

function running() {
  const [cmd, args] = process.platform === 'win32'
    ? ['tasklist', ['/fo', 'csv', '/nh']]
    : ['ps', ['-axo', 'comm=']];
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve({ claude: 0, codex: 0 });
      // tasklist: "claude.exe","1234",… → keep the first column
      const lines = process.platform === 'win32' ? stdout.split(/\r?\n/).map((l) => l.split('","')[0]) : stdout;
      resolve(countRunning(Array.isArray(lines) ? lines.join('\n') : lines));
    });
  });
}

function runInstaller(args, { home, env } = {}) {
  const out = [];
  const opts = { log: (m) => out.push(m), error: (m) => out.push(m) };
  if (home) opts.home = home;
  if (env) opts.env = env;
  let code;
  try { code = installer.run(args, opts); } catch (e) { out.push(e.message); code = 1; }
  return { ok: code === 0, message: out.join('\n') };
}

/**
 * Adds (or removes) the TM-ONE hooks for one tool, with the same installer as `npx … install`.
 * `app`: the packaged TM-ONE.app (macOS), whose own Node.js then runs the hooks.
 */
function connect(id, { uninstall = false, home, env, app } = {}) {
  if (!TOOLS.some((t) => t.id === id)) return { ok: false, message: `Unknown tool: ${id}` };
  return runInstaller([uninstall ? 'uninstall' : 'install', `--${id}`, ...(app && !uninstall ? ['--app', app] : [])], { home, env });
}

/**
 * The packaged app, at every launch: brings the connected tools' hooks and ~/.tm-one/app up to
 * date with this version of the app. Tools that aren't connected are left alone, and so are
 * files that wouldn't change (Codex asks to approve its hooks again whenever they do).
 */
function refresh(app, { home, env } = {}) {
  const ids = detect({ home, env }).filter((t) => t.hooks).map((t) => t.id);
  if (!ids.length) return null;
  return runInstaller(['install', ...ids.map((id) => `--${id}`), '--app', app], { home, env });
}

module.exports = { detect, running, countRunning, connect, refresh, hasTmOneHooks, TOOLS };
