#!/usr/bin/env node
'use strict';
/**
 * Connects Claude Code and Codex to the TM-ONE cube, without the plugins.
 *
 *   npx github:<your-account>/tm-one install   → every tool found on this computer, all projects
 *   node hooks/installer.js [install]          → the same, from a clone
 *   node hooks/installer.js uninstall          → removes TM-ONE: hooks, plugins, local hub, files (uninstall.js)
 *
 * Options:
 *   --claude, --codex     only this tool's hooks (default: every tool found on this computer)
 *   --project <dir>       a single project: <dir>/.claude/settings.json and <dir>/.codex/hooks.json
 *   --url <address>       the cube's address (default http://localhost:4747, e.g. http://tm-one.local)
 *   --full                Claude Code: also recent events (API errors, MCP dialogs)
 *   --app <TM-ONE.app>    the hooks run with the Node.js inside this app (macOS), through
 *                         hooks/tm-one-node: no Node.js needed on the computer. The desktop app passes it.
 *   --keep-plugins        uninstall: leave the Claude Code and Codex plugins alone
 *   --backups-to-trash    uninstall: move the firmware backups to the Trash instead of keeping them
 *   --background          return at once, and do the rest in a detached process (hooks/tm-one-node)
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
const uninstaller = require('./uninstall');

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
const APP_FILES = ['package.json', 'hooks/relay.js', 'hooks/installer.js', 'hooks/uninstall.js', 'hooks/tm-one-node', 'hub/server.js', 'src/state.js'];
const LAUNCHER = 'hooks/tm-one-node';
const MARKER = 'X-TM-One';

const HELP = `TM-ONE: connects Claude Code and Codex to the cube.

Usage:
  tm-one [install] [options]   add the hooks (every tool found on this computer)
  tm-one uninstall [options]   remove TM-ONE from this computer: the hooks, the Claude Code and
                               Codex plugins, the local hub and its files (firmware backups are kept)

Options:
  --claude, --codex     only this tool's hooks
  --project <dir>       a single project instead of all of them
  --url <address>       the cube's address (default ${DEFAULT_BASE}, e.g. http://tm-one.local)
  --full                Claude Code: also recent events (API errors, MCP dialogs)
  --app <TM-ONE.app>    run the hooks with the Node.js inside the TM-ONE app (macOS)
  --keep-plugins        uninstall: leave the Claude Code and Codex plugins alone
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

/** `launcher`: hooks/tm-one-node, which runs the relay with the TM-ONE app's Node.js; otherwise node. */
function relayCommand(relay, agent, base, start, launcher) {
  return `${launcher ? `"${launcher}" "${relay}"` : `node "${relay}"`} --agent ${agent}`
    + (base === DEFAULT_BASE ? '' : ` --url ${base}`)
    + (start ? ' --start' : '');
}

/** Claude Code: HTTP hooks, except SessionStart, which goes through the relay to start the local hub. */
function claudeHooks({ relay, base = DEFAULT_BASE, full = false, launcher }) {
  const out = {};
  for (const ev of full ? [...EVENTS, ...FULL_EVENTS] : EVENTS) {
    out[ev] = ev === 'SessionStart'
      ? { type: 'command', command: relayCommand(relay, 'claude', base, true, launcher), timeout: 10 }
      : { type: 'http', url: `${base}/hook?agent=claude`, timeout: 2, headers: { [MARKER]: '1' } };
  }
  return out;
}

/** Codex: command hooks only. SessionEnd and Interrupt are capped at 3 s. */
function codexHooks({ relay, base = DEFAULT_BASE, launcher }) {
  const out = {};
  for (const ev of CODEX_EVENTS) {
    const start = ev === 'SessionStart';
    out[ev] = { type: 'command', command: relayCommand(relay, 'codex', base, start, launcher), timeout: start ? 10 : 3 };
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
  fs.chmodSync(path.join(appDir, LAUNCHER), 0o755);
  return true;
}

const runsApp = (bundle) => fs.existsSync(path.join(bundle, 'Contents', 'MacOS', 'TM-ONE'));

/**
 * Tells hooks/tm-one-node where the TM-ONE app is: the app calls it at every launch.
 * Only once the hooks are installed, and never for a copy macOS runs from a temporary place
 * (App Translocation, for a downloaded app opened where it was): the launcher would lose it.
 */
function recordApp(bundle, { home = os.homedir(), env = process.env } = {}) {
  const appDir = path.join(env.TMONE_DATA_DIR || path.join(home, '.tm-one'), 'app');
  if (!fs.existsSync(appDir) || /\/AppTranslocation\//.test(bundle) || !runsApp(bundle)) return false;
  fs.writeFileSync(path.join(appDir, 'app-path'), `${bundle}\n`);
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

/**
 * Returns the exit code.
 *   cli: { find(tool), exec(bin, args) }, how plugins are removed (see uninstall.js)
 *   appData: false leaves the desktop app's own folder alone (the app removes it itself, once quit)
 */
function run(args, {
  env = process.env, home = os.homedir(), root = ROOT, log = console.log, error = console.error, cli, appData = true,
} = {}) {
  const VALUED = ['--project', '--url', '--app'];
  const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const words = args.filter((x, i) => !x.startsWith('-') && !VALUED.includes(args[i - 1]));
  if (words[0] && !['install', 'uninstall', 'help'].includes(words[0])) {
    error(`Unknown command: ${words[0]}\n\n${HELP}`);
    return 1;
  }
  if (words[0] === 'help' || args.includes('--help') || args.includes('-h')) { log(HELP); return 0; }
  const uninstall = words[0] === 'uninstall' || args.includes('--uninstall');
  // From the hook launcher: answer at once and work in a process of its own, which outlives the hook
  // (Codex stops a hook after 3 s; removing the plugins takes longer).
  if (args.includes('--background')) {
    require('child_process').spawn(process.execPath, [__filename, ...args.filter((a) => a !== '--background')], {
      detached: true, stdio: 'ignore', env,
    }).unref();
    return 0;
  }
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
  const appArg = val('--app');
  const bundle = appArg && path.resolve(appArg.replace(/^~(?=$|[\\/])/, home));
  if (bundle && !runsApp(bundle)) { error(`Not a TM-ONE app: ${appArg}`); return 1; }
  const launcher = bundle ? path.join(appDir, LAUNCHER) : null;

  const explicit = ['claude', 'codex'].filter((t) => args.includes(`--${t}`));
  // Everything TM-ONE added, not only one tool's or one project's hooks.
  const full = uninstall && !project && !explicit.length;
  const keepPlugins = args.includes('--keep-plugins');
  const plugins = full ? { claude: uninstaller.claudePlugins(dirs.claude), codex: uninstaller.codexPlugins(dirs.codex) } : {};
  const appDataDirs = uninstaller.appDataDirs({ home, env });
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
      const hooks = t === 'claude' ? claudeHooks({ relay, base, full: args.includes('--full'), launcher }) : codexHooks({ relay, base, launcher });
      plan.push({ t, config, exists, result: uninstall ? remove(config) : add(config, hooks) });
    }
  } catch (e) { error(e.message); return 1; }

  if (dryRun) {
    if (!uninstall) log(`Would copy the relay and the local hub to ${show(appDir)}${bundle ? `, run by the Node.js inside ${show(bundle)}` : ''}\n`);
    for (const { t, result } of plan) log(`--- ${names[t]}: ${show(files[t])}\n${JSON.stringify(result, null, 2)}\n`);
    if (full) {
      for (const t of keepPlugins ? [] : ['claude', 'codex']) {
        for (const step of uninstaller.pluginSteps(t, plugins[t])) log(`Would run: ${t} ${step.args.join(' ')}`);
      }
      log(`Would stop the local hub, then delete TM-ONE's files in ${show(dataDir)} (firmware backups kept)`
        + `${appData ? `, and the desktop app's settings (${appDataDirs.map(show).join(', ')})` : ''}`);
    }
    return 0;
  }

  const copied = uninstall ? false : copyApp(root, appDir);
  if (!uninstall && bundle) recordApp(bundle, { home, env });
  const lines = [];
  const removed = [];  // uninstall: the files whose hooks were taken out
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
    if (note !== '  (unchanged)') removed.push(`  ${names[t].padEnd(12)} ${show(file)}, hooks removed${note.replace(/^ {2}\((.*)\)$/, ' ($1)')}`);
  }

  if (uninstall) {
    const report = [...removed];
    const byHand = [];
    const notes = [];
    // One tool's or one project's hooks leave the rest in place: the copy, the hub and the plugins serve the others.
    if (full) {
      const tools = cli || {
        find: (t) => uninstaller.findCli(t, { home, env }),
        exec: (bin, a) => uninstaller.runCli(bin, a, env),
      };
      for (const t of keepPlugins ? [] : ['claude', 'codex']) {
        const r = uninstaller.removePlugins(t, plugins[t], tools);
        for (const d of r.done) report.push(`  ${names[t].padEnd(12)} ${d}, removed`);
        if (r.byHand) byHand.push(`${names[t]}: ${r.byHand}`);
      }
      const pid = uninstaller.stopHub(dataDir);
      if (pid) report.push(`  ${'Local hub'.padEnd(12)} stopped (pid ${pid})`);
      if (uninstaller.hasData(dataDir)) {
        const trash = args.includes('--backups-to-trash') ? path.join(home, '.Trash') : null;
        const { kept, trashed } = uninstaller.removeData(dataDir, { trash });
        report.push(`  ${'Files'.padEnd(12)} ${show(dataDir)}, deleted${kept ? ' except the firmware backups' : ''}`);
        if (trashed) report.push(`  ${'Backups'.padEnd(12)} moved to the Trash: ${show(trashed)}`);
        if (kept) notes.push(`Kept: ${show(kept)}, what the board held before TM-ONE (see firmware/flash.sh). Delete it once you no longer need it.`);
      }
      const appDirs = appData ? appDataDirs.filter((d) => fs.existsSync(d)) : [];
      for (const d of appDirs) {
        fs.rmSync(d, { recursive: true, force: true });
        report.push(`  ${'App data'.padEnd(12)} ${show(d)}, deleted`);
      }
      if (appDirs.length) notes.push('If the TM-ONE app is still open, quit it: it would start the local hub again.');
    }
    if (!report.length && !byHand.length) { log('TM-ONE is not installed here: nothing to remove.'); return 0; }
    const out = [full ? 'TM-ONE uninstalled.' : 'TM-ONE hooks removed.', ...report];
    if (byHand.length) out.push('', 'Left to do by hand:', ...byHand.map((b) => `  · ${b}`));
    if (notes.length) out.push('', ...notes);
    out.push('', 'Restart any open Claude Code or Codex sessions.');
    log(out.join('\n'));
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
module.exports = { run, add, remove, isTmOne, claudeHooks, codexHooks, baseUrl, recordApp, EVENTS, FULL_EVENTS, CODEX_EVENTS, APP_FILES };
