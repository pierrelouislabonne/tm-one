'use strict';
/**
 * Finds Claude Code and Codex on this computer, tells how they reach the cube, and connects them.
 *
 * "Connected" means the TM-ONE plugin is enabled, or the TM-ONE hooks are in the tool's
 * user configuration (the one-command install). Both at once means every event arrives twice.
 * Project-level hooks (--project) are not looked at.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const installer = require('./core').load('hooks/installer');

const TOOLS = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function hasTmOneHooks(config) {
  return Object.values((config && config.hooks) || {})
    .some((groups) => (groups || []).some((g) => (g.hooks || []).some(installer.isTmOne)));
}

/** Claude Code lists plugins in settings.json: "enabledPlugins": { "tm-one@<marketplace>": true } */
function claudePluginEnabled(settings) {
  return Object.entries((settings && settings.enabledPlugins) || {}).some(([k, on]) => on === true && k.startsWith('tm-one@'));
}

/** Codex lists plugins in config.toml: [plugins."tm-one@<marketplace>"] then enabled = true */
function codexPluginEnabled(toml) {
  let inside = false;
  for (const raw of String(toml || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) { inside = /^\[plugins\."tm-one@[^"]+"\]$/.test(line); continue; }
    if (inside && /^enabled\s*=\s*true\b/.test(line)) return true;
  }
  return false;
}

/** [{ id, name, installed, plugin, hooks }] for Claude Code and Codex. */
function detect({ home = os.homedir(), env = process.env } = {}) {
  const claudeDir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexDir = env.CODEX_HOME || path.join(home, '.codex');
  const claudeSettings = readJson(path.join(claudeDir, 'settings.json'));
  return [
    {
      ...TOOLS[0],
      installed: fs.existsSync(claudeDir),
      plugin: claudePluginEnabled(claudeSettings),
      hooks: hasTmOneHooks(claudeSettings),
    },
    {
      ...TOOLS[1],
      installed: fs.existsSync(codexDir),
      plugin: codexPluginEnabled(readText(path.join(codexDir, 'config.toml'))),
      hooks: hasTmOneHooks(readJson(path.join(codexDir, 'hooks.json'))),
    },
  ];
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

/**
 * Adds (or removes) the TM-ONE hooks for one tool, with the same installer as `npx … install`.
 * `app`: the packaged TM-ONE.app (macOS), whose own Node.js then runs the hooks.
 */
function connect(id, { uninstall = false, home, env, app } = {}) {
  if (!TOOLS.some((t) => t.id === id)) return { ok: false, message: `Unknown tool: ${id}` };
  const out = [];
  const opts = { log: (m) => out.push(m), error: (m) => out.push(m) };
  if (home) opts.home = home;
  if (env) opts.env = env;
  let code;
  const args = [uninstall ? 'uninstall' : 'install', `--${id}`, ...(app && !uninstall ? ['--app', app] : [])];
  try { code = installer.run(args, opts); } catch (e) { out.push(e.message); code = 1; }
  return { ok: code === 0, message: out.join('\n') };
}

module.exports = { detect, running, countRunning, connect, claudePluginEnabled, codexPluginEnabled, hasTmOneHooks, TOOLS };
