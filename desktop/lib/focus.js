'use strict';
/**
 * Brings forward the session clicked in the menu bar, where it runs (macOS): its very tab in
 * Terminal, found by its tty; any other app (VS Code, Cursor, the Claude app…) as a whole.
 * Terminal is driven with AppleScript: macOS asks once to let TM-ONE control it.
 *
 * A session knows where it runs from its SessionStart, through the relay (hooks/relay.js): `tty`
 * and `app`, a bundle id, checked by the hub (src/state.js) and here again. A session started
 * before TM-ONE knows neither: locate() then looks for it among the running agents, by its folder.
 */
const { execFile } = require('child_process');

// The tty comes in as the script's argument, never inside its text.
const TERMINAL = `on run argv
  set wanted to item 1 of argv
  if application "Terminal" is not running then return "missing"
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is wanted then
          set miniaturized of w to false
          set selected of t to true
          set index of w to 1
          activate
          return "found"
        end if
      end repeat
    end repeat
  end tell
  return "missing"
end run`;

const SCRIPTS = { 'com.apple.Terminal': TERMINAL };
const TTY = /^\/dev\/ttys\d{1,4}$/;
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/;

/** What brings the session forward: [command, args], or null when it can't be found. */
function plan({ tty, app } = {}) {
  if (typeof app !== 'string' || !BUNDLE.test(app)) return null;
  if (SCRIPTS[app] && typeof tty === 'string' && TTY.test(tty)) return ['osascript', ['-e', SCRIPTS[app], tty]];
  return ['open', ['-b', app]];
}

/** A command's output, or '' (what it wrote before failing, when it did). */
function outputOf(run, cmd, args) {
  return new Promise((resolve) => {
    run(cmd, args, { timeout: 3000 }, (_err, stdout) => resolve(String(stdout || '')));
  });
}

/** The outermost app bundle in a path: `/Applications/Visual Studio Code.app`, or ''. */
function bundleOf(path) {
  const i = path.indexOf('.app/');
  return i < 0 ? '' : path.slice(0, i + 4);
}

/**
 * Where a session that doesn't know it runs, found among the running agents: a process of its
 * agent (`claude`, `codex`) whose folder is the session's, not on a terminal another session holds.
 * Its app is that of its closest ancestor inside an app bundle (VS Code, Terminal, the Claude app…);
 * its terminal, its own when it has one. Several such agents: the first one's app, and no terminal.
 * Resolves { tty?, app? }, or {} when none is found.
 */
async function locate(session, others = [], { run = execFile } = {}) {
  if (!session || !session.cwd || !session.agent) return {};
  const procs = new Map();
  for (const line of (await outputOf(run, 'ps', ['-A', '-o', 'pid=,ppid=,tty=,comm='])).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m) procs.set(Number(m[1]), { parent: Number(m[2]), tty: m[3], path: m[4] });
  }
  const agents = [...procs].filter(([, p]) => p.path.split('/').pop() === session.agent).map(([pid]) => pid);
  if (!agents.length) return {};
  // Each agent's folder, from lsof: `p<pid>`, then `n<folder>`.
  const cwd = new Map();
  let pid = 0;
  for (const line of (await outputOf(run, 'lsof', ['-a', '-d', 'cwd', '-p', agents.join(','), '-Fn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && pid) cwd.set(pid, line.slice(1));
  }
  const taken = new Set(others.filter((o) => o.key !== session.key && o.tty).map((o) => o.tty));
  const found = agents.filter((a) => cwd.get(a) === session.cwd).map((a) => {
    const own = procs.get(a);
    const tty = /^ttys\d+$/.test(own.tty) ? `/dev/${own.tty}` : '';
    let bundle = '';
    for (let at = own.parent, n = 0; procs.has(at) && n < 12 && !bundle; at = procs.get(at).parent, n++) bundle = bundleOf(procs.get(at).path);
    return { tty, bundle };
  }).filter((f) => f.bundle && !(f.tty && taken.has(f.tty)));
  if (!found.length) return {};
  const app = (await outputOf(run, 'plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', `${found[0].bundle}/Contents/Info.plist`])).trim();
  if (!BUNDLE.test(app)) return {};
  return { ...(found.length === 1 && found[0].tty ? { tty: found[0].tty } : {}), app };
}

/**
 * Resolves true once something came forward, false when there is nowhere to go (main.js then
 * opens its window). A tab that is gone, or a terminal TM-ONE may not drive: the app all the same.
 */
function focus(session, { run = execFile, platform = process.platform } = {}) {
  const p = platform === 'darwin' ? plan(session) : null;
  if (!p) return Promise.resolve(false);
  const exec = ([cmd, args]) => new Promise((resolve) => {
    run(cmd, args, { timeout: 5000 }, (err, stdout) => resolve(err ? null : String(stdout || '').trim()));
  });
  return exec(p).then((out) => {
    if (out !== null && out !== 'missing') return true;
    if (p[0] !== 'osascript') return false;
    return exec(['open', ['-b', session.app]]).then((again) => again !== null);
  });
}

module.exports = { focus, plan, locate };
