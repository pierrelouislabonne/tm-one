#!/usr/bin/env node
'use strict';
/**
 * Connects Claude Code and Codex to the TM-ONE cube, without the plugins.
 *
 *   npx github:<your-account>/tm-one install   → every tool found on this computer, all projects
 *   node hooks/installer.js [install]          → the same, from a clone
 *   node hooks/installer.js uninstall          → removes only the TM-ONE hooks, and ~/.tm-one/app
 *
 * Options:
 *   --claude, --codex     only this tool (default: every tool found on this computer)
 *   --project <dir>       a single project: <dir>/.claude/settings.json and <dir>/.codex/hooks.json
 *   --url <address>       the cube's address (default http://localhost:4747, e.g. http://tm-one.local)
 *   --full                Claude Code: also recent events (API errors, MCP dialogs)
 *   --dry-run             prints the result without writing anything
 *
 * What it writes:
 *   ~/.tm-one/app/            a copy of the relay and the local hub (the npx cache is temporary)
 *   ~/.claude/settings.json   HTTP hooks, plus SessionStart → relay, which starts the local hub
 *   ~/.codex/hooks.json       command hooks → relay (Codex has no HTTP hooks)
 *
 * Each file is backed up before any change, and other hooks are kept.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_BASE = 'http://localhost:4747';

// Core Claude Code events, available in current versions.
const EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'Notification', 'Stop', 'SessionEnd',
];
// More recent Claude Code events (API errors, MCP dialogs): added with --full.
const FULL_EVENTS = ['PostToolUseFailure', 'StopFailure', 'Elicitation'];
// Codex events: the same set as hooks/codex.json.
const CODEX_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest',
  'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd',
];
// Everything the relay and the local hub need, copied to ~/.tm-one/app.
const APP_FILES = ['package.json', 'hooks/relay.js', 'hooks/installer.js', 'hub/server.js', 'src/state.js'];
const MARKER = 'X-TM-One';

const HELP = `TM-ONE: connects Claude Code and Codex to the cube.

Usage:
  tm-one [install] [options]   add the hooks (every tool found on this computer)
  tm-one uninstall [options]   remove only the TM-ONE hooks

Options:
  --claude, --codex     only this tool
  --project <dir>       a single project instead of all of them
  --url <address>       the cube's address (default ${DEFAULT_BASE}, e.g. http://tm-one.local)
  --full                Claude Code: also recent events (API errors, MCP dialogs)
  --dry-run             print the result without writing anything`;

/** TM-ONE hooks: the HTTP ones carry the X-TM-One header, the command ones call relay.js. */
function isTmOne(h) {
  if (!h) return false;
  if (h.type === 'http') return Boolean(h.headers && Object.prototype.hasOwnProperty.call(h.headers, MARKER));
  if (h.type === 'command') return /relay\.js"?\s+--agent\s/.test(h.command || '');
  return false;
}

/** Removes the TM-ONE hooks from a configuration, leaving the others alone. */
function remove(config) {
  const c = JSON.parse(JSON.stringify(config || {}));
  if (!c.hooks) return c;
  for (const ev of Object.keys(c.hooks)) {
    const groups = (c.hooks[ev] || [])
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isTmOne(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (groups.length) c.hooks[ev] = groups; else delete c.hooks[ev];
  }
  if (!Object.keys(c.hooks).length) delete c.hooks;
  return c;
}

/** Adds hooks ({ event: handler }), replacing any previous TM-ONE installation. */
function add(config, hooks) {
  const c = remove(config);
  c.hooks = c.hooks || {};
  for (const [ev, h] of Object.entries(hooks)) {
    c.hooks[ev] = c.hooks[ev] || [];
    c.hooks[ev].push({ hooks: [h] });
  }
  return c;
}

/** Accepts the address the older installer took: http://tm-one.local/hook?agent=claude → http://tm-one.local */
function baseUrl(url) {
  return (url || DEFAULT_BASE).replace(/\/hook(\?.*)?$/, '').replace(/\/+$/, '');
}

function relayCommand(relay, agent, base, start) {
  return `node "${relay}" --agent ${agent}`
    + (base === DEFAULT_BASE ? '' : ` --url ${base}`)
    + (start ? ' --start' : '');
}

/** Claude Code: HTTP hooks, except SessionStart, which goes through the relay to start the local hub. */
function claudeHooks({ relay, base = DEFAULT_BASE, full = false }) {
  const out = {};
  for (const ev of full ? [...EVENTS, ...FULL_EVENTS] : EVENTS) {
    out[ev] = ev === 'SessionStart'
      ? { type: 'command', command: relayCommand(relay, 'claude', base, true), timeout: 10 }
      : { type: 'http', url: `${base}/hook?agent=claude`, timeout: 2, headers: { [MARKER]: '1' } };
  }
  return out;
}

/** Codex: command hooks only. SessionEnd and Interrupt are capped at 3 s. */
function codexHooks({ relay, base = DEFAULT_BASE }) {
  const out = {};
  for (const ev of CODEX_EVENTS) {
    const start = ev === 'SessionStart';
    out[ev] = { type: 'command', command: relayCommand(relay, 'codex', base, start), timeout: start ? 10 : 3 };
  }
  return out;
}

function readConfig(file) {
  try { return { config: JSON.parse(fs.readFileSync(file, 'utf8')), exists: true }; } catch (e) {
    if (e.code === 'ENOENT') return { config: {}, exists: false };
    throw new Error(`Cannot read ${file}: ${e.message}\nFix this file, then run again.`);
  }
}

function backupFile(file) {
  const backup = `${file}.before-tm-one-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(file, backup);
  return backup;
}

const realpath = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** Copies the relay and the local hub out of the npx cache. Returns false when already running from the copy. */
function copyApp(root, appDir) {
  if (realpath(root) === realpath(appDir)) return false;
  fs.rmSync(appDir, { recursive: true, force: true });
  for (const f of APP_FILES) fs.cpSync(path.join(root, f), path.join(appDir, f), { recursive: true });
  return true;
}

/** The running hub's pid, or 0. simulator.pid: written by versions before the rename to hub/. */
function runningHub(dataDir) {
  for (const name of ['hub.pid', 'simulator.pid']) {
    try {
      const pid = Number(fs.readFileSync(path.join(dataDir, name), 'utf8'));
      process.kill(pid, 0);
      return pid;
    } catch { /* not this one */ }
  }
  return 0;
}

/** Returns the exit code. */
function run(args, { env = process.env, home = os.homedir(), root = ROOT, log = console.log, error = console.error } = {}) {
  const VALUED = ['--project', '--url'];
  const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const words = args.filter((x, i) => !x.startsWith('-') && !VALUED.includes(args[i - 1]));
  if (words[0] && !['install', 'uninstall', 'help'].includes(words[0])) {
    error(`Unknown command: ${words[0]}\n\n${HELP}`);
    return 1;
  }
  if (words[0] === 'help' || args.includes('--help') || args.includes('-h')) { log(HELP); return 0; }
  const uninstall = words[0] === 'uninstall' || args.includes('--uninstall');
  const dryRun = args.includes('--dry-run');
  const show = (p) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

  const projectArg = val('--project');
  const project = projectArg && path.resolve(projectArg.replace(/^~(?=$|[\\/])/, home));
  const dirs = {
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    codex: env.CODEX_HOME || path.join(home, '.codex'),
  };
  const files = {
    claude: project ? path.join(project, '.claude', 'settings.json') : path.join(dirs.claude, 'settings.json'),
    codex: project ? path.join(project, '.codex', 'hooks.json') : path.join(dirs.codex, 'hooks.json'),
  };
  const names = { claude: 'Claude Code', codex: 'Codex' };
  const dataDir = env.TMONE_DATA_DIR || path.join(home, '.tm-one');
  const appDir = path.join(dataDir, 'app');
  const relay = path.join(appDir, 'hooks', 'relay.js');
  const base = baseUrl(val('--url'));

  const explicit = ['claude', 'codex'].filter((t) => args.includes(`--${t}`));
  const tools = explicit.length ? explicit
    : ['claude', 'codex'].filter((t) => fs.existsSync(uninstall ? files[t] : dirs[t]));
  if (!uninstall && !tools.length) {
    error(`Neither Claude Code (${show(dirs.claude)}) nor Codex (${show(dirs.codex)}) found on this computer.\n`
      + 'Pass --claude and/or --codex to configure them anyway.');
    return 1;
  }

  // Read everything first: a broken file stops the run before anything is written.
  const plan = [];
  try {
    for (const t of tools) {
      const { config, exists } = readConfig(files[t]);
      if (uninstall && !exists) continue;
      const hooks = t === 'claude' ? claudeHooks({ relay, base, full: args.includes('--full') }) : codexHooks({ relay, base });
      plan.push({ t, config, exists, result: uninstall ? remove(config) : add(config, hooks) });
    }
  } catch (e) { error(e.message); return 1; }

  if (dryRun) {
    if (!uninstall) log(`Would copy the relay and the local hub to ${show(appDir)}\n`);
    for (const { t, result } of plan) log(`--- ${names[t]}: ${show(files[t])}\n${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }

  const copied = uninstall ? false : copyApp(root, appDir);
  const lines = [];
  let changed = 0;
  for (const { t, config, exists, result } of plan) {
    const file = files[t];
    let note = '';
    if (exists && JSON.stringify(result) === JSON.stringify(config)) {
      note = '  (unchanged)';
    } else {
      changed += 1;
      if (exists) note = `  (backup: ${path.basename(backupFile(file))})`;
      // A hooks.json that only held TM-ONE goes away with it. Claude Code's settings.json always stays.
      if (uninstall && t === 'codex' && !Object.keys(result).length) {
        fs.rmSync(file);
      } else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
      }
    }
    lines.push(`  ${names[t].padEnd(12)} ${show(file)}${note}`);
  }

  if (uninstall) {
    // The copy serves every project: only a full uninstall removes it.
    const removeApp = !project && !explicit.length && fs.existsSync(appDir);
    if (removeApp) fs.rmSync(appDir, { recursive: true, force: true });
    if (!changed && !removeApp) { log('No TM-ONE hooks found: nothing to remove.'); return 0; }
    log(['TM-ONE hooks removed.', ...lines, ...(removeApp ? [`  ${'Files'.padEnd(12)} ${show(appDir)} (deleted)`] : [])].join('\n'));
    const pid = runningHub(dataDir);
    if (pid) log(`\nThe local hub is still running. To stop it: kill ${pid}`);
    log('Restart any open Claude Code or Codex sessions.');
    return 0;
  }

  const local = base === DEFAULT_BASE;
  const out = [`TM-ONE installed → ${base}`, ...lines, `  ${'Files'.padEnd(12)} ${show(appDir)}`, '', 'Next:'];
  if (tools.includes('claude')) {
    out.push(`  · Claude Code: open a new session.${local ? ' The local hub starts on its own: open the TM-ONE desktop app to see the cube.' : ''}`);
    const enabled = Object.entries(plan.find((p) => p.t === 'claude').result.enabledPlugins || {});
    if (enabled.some(([k, on]) => on && k.startsWith('tm-one@'))) {
      out.push('    The TM-ONE plugin is also enabled: every event would arrive twice. Disable it in /plugins.');
    }
  }
  if (tools.includes('codex')) {
    out.push('  · Codex: approve the hooks once (/hooks in the CLI, Settings › Hooks in the app). Codex skips them until then.');
    if (project) out.push('    Project hooks only run once the project is trusted.');
  }
  const pid = copied && runningHub(dataDir);
  if (pid) out.push(`  · The local hub is running an older copy. To update it: kill ${pid} (the next session restarts it).`);
  out.push('', `To remove: node "${path.join(appDir, 'hooks', 'installer.js')}" uninstall`);
  log(out.join('\n'));
  return 0;
}

if (require.main === module) process.exitCode = run(process.argv.slice(2));
module.exports = { run, add, remove, isTmOne, claudeHooks, codexHooks, baseUrl, EVENTS, FULL_EVENTS, CODEX_EVENTS, APP_FILES };
