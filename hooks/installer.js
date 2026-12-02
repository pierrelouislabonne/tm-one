#!/usr/bin/env node
'use strict';
/**
 * Connects Claude Code and Codex to the TM-ONE app: the app's Connect button runs it.
 *
 *   npx github:<your-account>/tm-one install   → every tool found on this computer, all projects
 *   node hooks/installer.js [install]          → the same, from a clone
 *   node hooks/installer.js uninstall          → removes TM-ONE: hooks and files (uninstall.js)
 *
 * Options:
 *   --claude, --codex     only this tool's hooks (default: every tool found on this computer)
 *   --project <dir>       a single project: <dir>/.claude/settings.json and <dir>/.codex/hooks.json
 *   --full                Claude Code: also recent events (API errors, MCP dialogs)
 *   --app <TM-ONE.app>    the hooks run with the Node.js inside this app (macOS), through
 *                         hooks/tm-one-node: no Node.js needed on the computer. The app passes it.
 *   --backups-to-trash    uninstall: move the firmware backups to the Trash instead of keeping them
 *   --background          return at once, and do the rest in a detached process (hooks/tm-one-node)
 *   --dry-run             prints the result without writing anything
 *
 * What it writes:
 *   ~/.tm-one/app/            a copy of the relay (the npx cache is temporary, the app may move)
 *   ~/.claude/settings.json   HTTP hooks, plus SessionStart → relay (Claude Code only runs commands there)
 *   ~/.codex/hooks.json       command hooks → relay (Codex has no HTTP hooks)
 *
 * Each file is backed up before any change, and other hooks are kept.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config');
const uninstaller = require('./uninstall');

const ROOT = path.join(__dirname, '..');

// Core Claude Code events, available in current versions.
const EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'Notification', 'Stop', 'SessionEnd',
];
// More recent Claude Code events (API errors, MCP dialogs): added with --full.
const FULL_EVENTS = ['PostToolUseFailure', 'StopFailure', 'Elicitation'];
// Codex events.
const CODEX_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest',
  'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd',
];
// What the hooks run, copied to ~/.tm-one/app. package.json keeps these files CommonJS.
const APP_FILES = ['package.json', 'hooks/relay.js', 'hooks/installer.js', 'hooks/uninstall.js', 'hooks/tm-one-node', 'src/config.js'];
const LAUNCHER = 'hooks/tm-one-node';
const MARKER = 'X-TM-One';
// Where the session runs (cli, claude-vscode, claude-desktop…), on every HTTP hook: Claude Code
// fills in the variable itself (allowedEnvVars), so the hub knows it even for a session it didn't see start.
const ENTRYPOINT_HEADER = 'X-TM-One-Entrypoint';

const HELP = `TM-ONE: connects Claude Code and Codex to the TM-ONE app.

Usage:
  tm-one [install] [options]   add the hooks (every tool found on this computer)
  tm-one uninstall [options]   remove TM-ONE from this computer: the hooks and TM-ONE's files
                               (firmware backups are kept)

Options:
  --claude, --codex     only this tool's hooks
  --project <dir>       a single project instead of all of them
  --full                Claude Code: also recent events (API errors, MCP dialogs)
  --app <TM-ONE.app>    run the hooks with the Node.js inside the TM-ONE app (macOS)
  --dry-run             print the result without writing anything`;

/** TM-ONE hooks: the HTTP ones carry the X-TM-One header, the command ones call relay.js. */
function isTmOne(h) {
  if (!h) return false;
  if (h.type === 'http') return Boolean(h.headers && Object.prototype.hasOwnProperty.call(h.headers, MARKER));
  if (h.type === 'command') return /relay\.js"?\s+--agent\s/.test(h.command || '');
  return false;
}

/** Removes the TM-ONE hooks from a configuration, leaving the others alone. */
function remove(settings) {
  const c = JSON.parse(JSON.stringify(settings || {}));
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
function add(settings, hooks) {
  const c = remove(settings);
  c.hooks = c.hooks || {};
  for (const [ev, h] of Object.entries(hooks)) {
    c.hooks[ev] = c.hooks[ev] || [];
    c.hooks[ev].push({ hooks: [h] });
  }
  return c;
}

/** `launcher`: hooks/tm-one-node, which runs the relay with the TM-ONE app's Node.js; otherwise node. */
function relayCommand(relay, agent, launcher) {
  return `${launcher ? `"${launcher}" "${relay}"` : `node "${relay}"`} --agent ${agent}`;
}

/**
 * Claude Code: HTTP hooks, except SessionStart (commands only), which goes through the relay.
 * That one also lets hooks/tm-one-node notice an app put in the Trash. The HTTP ones send
 * CLAUDE_CODE_ENTRYPOINT in a header, as the relay does in its body.
 */
function claudeHooks({ relay, full = false, launcher }) {
  const out = {};
  for (const ev of full ? [...EVENTS, ...FULL_EVENTS] : EVENTS) {
    out[ev] = ev === 'SessionStart'
      ? { type: 'command', command: relayCommand(relay, 'claude', launcher), timeout: 3 }
      : {
        type: 'http', url: `${config.BASE}/hook?agent=claude`, timeout: 2,
        headers: { [MARKER]: '1', [ENTRYPOINT_HEADER]: '$CLAUDE_CODE_ENTRYPOINT' },
        allowedEnvVars: ['CLAUDE_CODE_ENTRYPOINT'],
      };
  }
  return out;
}

/** Codex: command hooks only. SessionEnd and Interrupt are capped at 3 s. */
function codexHooks({ relay, launcher }) {
  const out = {};
  for (const ev of CODEX_EVENTS) out[ev] = { type: 'command', command: relayCommand(relay, 'codex', launcher), timeout: 3 };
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

/** Copies what the hooks run out of the npx cache or the app. Does nothing when already running from the copy. */
function copyApp(root, appDir) {
  if (realpath(root) === realpath(appDir)) return;
  fs.rmSync(appDir, { recursive: true, force: true });
  for (const f of APP_FILES) fs.cpSync(path.join(root, f), path.join(appDir, f), { recursive: true });
  fs.chmodSync(path.join(appDir, LAUNCHER), 0o755);
}

const runsApp = (bundle) => fs.existsSync(path.join(bundle, 'Contents', 'MacOS', 'TM-ONE'));

/**
 * Tells hooks/tm-one-node where the TM-ONE app is: the app calls it at every launch.
 * Only once the hooks are installed, and never for a copy macOS runs from a temporary place
 * (App Translocation, for a downloaded app opened where it was): the launcher would lose it.
 */
function recordApp(bundle, { home = os.homedir(), env = process.env } = {}) {
  const appDir = path.join(config.dataDir({ env, home }), 'app');
  if (!fs.existsSync(appDir) || /\/AppTranslocation\//.test(bundle) || !runsApp(bundle)) return false;
  fs.writeFileSync(path.join(appDir, 'app-path'), `${bundle}\n`);
  return true;
}

/**
 * Returns the exit code.
 *   appData: false leaves the desktop app's own folders alone (the app removes them itself, once quit)
 */
function run(args, {
  env = process.env, home = os.homedir(), root = ROOT, log = console.log, error = console.error, appData = true,
} = {}) {
  const VALUED = ['--project', '--app'];
  const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const words = args.filter((x, i) => !x.startsWith('-') && !VALUED.includes(args[i - 1]));
  if (words[0] && !['install', 'uninstall', 'help'].includes(words[0])) {
    error(`Unknown command: ${words[0]}\n\n${HELP}`);
    return 1;
  }
  if (words[0] === 'help' || args.includes('--help') || args.includes('-h')) { log(HELP); return 0; }
  const uninstall = words[0] === 'uninstall';
  // From the hook launcher: answer at once and work in a process of its own, which outlives the hook
  // (Codex stops a hook after 3 s).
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
  const dirs = config.toolDirs({ env, home });
  const files = {
    claude: project ? path.join(project, '.claude', 'settings.json') : path.join(dirs.claude, 'settings.json'),
    codex: project ? path.join(project, '.codex', 'hooks.json') : path.join(dirs.codex, 'hooks.json'),
  };
  const names = { claude: 'Claude Code', codex: 'Codex' };
  const dataDir = config.dataDir({ env, home });
  const appDir = path.join(dataDir, 'app');
  const relay = path.join(appDir, 'hooks', 'relay.js');
  const appArg = val('--app');
  const bundle = appArg && path.resolve(appArg.replace(/^~(?=$|[\\/])/, home));
  if (bundle && !runsApp(bundle)) { error(`Not a TM-ONE app: ${appArg}`); return 1; }
  const launcher = bundle ? path.join(appDir, LAUNCHER) : null;

  const explicit = ['claude', 'codex'].filter((t) => args.includes(`--${t}`));
  // Everything TM-ONE added, not only one tool's or one project's hooks.
  const full = uninstall && !project && !explicit.length;
  const appDirs = uninstaller.appDirs({ home, env });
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
      const { config: current, exists } = readConfig(files[t]);
      if (uninstall && !exists) continue;
      const hooks = t === 'claude' ? claudeHooks({ relay, full: args.includes('--full'), launcher }) : codexHooks({ relay, launcher });
      plan.push({ t, config: current, exists, result: uninstall ? remove(current) : add(current, hooks) });
    }
  } catch (e) { error(e.message); return 1; }

  if (dryRun) {
    if (!uninstall) log(`Would copy the relay to ${show(appDir)}${bundle ? `, run by the Node.js inside ${show(bundle)}` : ''}\n`);
    for (const { t, result } of plan) log(`--- ${names[t]}: ${show(files[t])}\n${JSON.stringify(result, null, 2)}\n`);
    if (full) {
      log(`Would delete TM-ONE's files in ${show(dataDir)} (firmware backups kept)`
        + `${appData ? `, and the desktop app's settings and log (${appDirs.map(show).join(', ')})` : ''}`);
    }
    return 0;
  }

  if (!uninstall) copyApp(root, appDir);
  if (!uninstall && bundle) recordApp(bundle, { home, env });
  const lines = [];
  const report = [];  // uninstall: what went
  for (const { t, config: current, exists, result } of plan) {
    const file = files[t];
    let note = '';
    if (exists && JSON.stringify(result) === JSON.stringify(current)) {
      note = '  (unchanged)';
    } else {
      if (exists) note = `  (backup: ${path.basename(backupFile(file))})`;
      // A hooks.json that only held TM-ONE goes away with it. Claude Code's settings.json always stays.
      if (uninstall && t === 'codex' && !Object.keys(result).length) {
        fs.rmSync(file);
      } else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
      }
      report.push(`  ${names[t].padEnd(12)} ${show(file)}, hooks removed${note.replace(/^ {2}\((.*)\)$/, ' ($1)')}`);
    }
    lines.push(`  ${names[t].padEnd(12)} ${show(file)}${note}`);
  }

  if (uninstall) {
    const notes = [];
    // One tool's or one project's hooks leave the rest in place: the copy serves the others.
    if (full) {
      if (uninstaller.hasData(dataDir)) {
        const trash = args.includes('--backups-to-trash') ? path.join(home, '.Trash') : null;
        const { kept, trashed } = uninstaller.removeData(dataDir, { trash });
        report.push(`  ${'Files'.padEnd(12)} ${show(dataDir)}, deleted${kept ? ' except the firmware backups' : ''}`);
        if (trashed) report.push(`  ${'Backups'.padEnd(12)} moved to the Trash: ${show(trashed)}`);
        if (kept) notes.push(`Kept: ${show(kept)}, what the board held before TM-ONE (see firmware/flash.sh). Delete it once you no longer need it.`);
      }
      const found = appData ? appDirs.filter((d) => fs.existsSync(d)) : [];
      for (const d of found) {
        fs.rmSync(d, { recursive: true, force: true });
        report.push(`  ${'App data'.padEnd(12)} ${show(d)}, deleted`);
      }
      if (found.length) notes.push('If the TM-ONE app is still open, quit it.');
    }
    if (!report.length) { log('TM-ONE is not installed here: nothing to remove.'); return 0; }
    const out = [full ? 'TM-ONE uninstalled.' : 'TM-ONE hooks removed.', ...report];
    if (notes.length) out.push('', ...notes);
    out.push('', 'Restart any open Claude Code or Codex sessions.');
    log(out.join('\n'));
    return 0;
  }

  const out = ['TM-ONE installed', ...lines, `  ${'Files'.padEnd(12)} ${show(appDir)}`, '', 'Next:'];
  if (tools.includes('claude')) {
    out.push('  · Claude Code: open a new session.');
  }
  if (tools.includes('codex')) {
    out.push('  · Codex: approve the hooks once (/hooks in the CLI, Settings › Hooks in the app). Codex skips them until then.');
    if (project) out.push('    Project hooks only run once the project is trusted.');
  }
  out.push('  · The cube follows your agents while the TM-ONE app runs.', '', `To remove: node "${path.join(appDir, 'hooks', 'installer.js')}" uninstall`);
  log(out.join('\n'));
  return 0;
}

if (require.main === module) process.exitCode = run(process.argv.slice(2));
module.exports = { run, add, remove, isTmOne, claudeHooks, codexHooks, recordApp, EVENTS, FULL_EVENTS, CODEX_EVENTS, APP_FILES };
