#!/usr/bin/env node
'use strict';
/**
 * TM-ONE relay: reads a hook's JSON on standard input and sends the hub what it needs of it.
 *
 *   node hooks/relay.js --agent codex     → POST http://localhost:4747/hook?agent=codex
 *
 * Used by every Codex hook (Codex has no HTTP hooks), and by SessionStart in Claude Code (it only
 * runs commands there). The hub runs inside the TM-ONE app: with the app quit, nothing follows the
 * agents, and the relay gives up quietly.
 *
 * Rules:
 *   - Only the fields the hub reads are sent: a hook's JSON also holds the prompt and the
 *     tools' inputs and outputs.
 *   - At SessionStart, it adds where the session can be found again (macOS): `tty`, its terminal,
 *     and `app`, the bundle id of the app it runs in. The menu bar brings that tab forward
 *     (desktop/lib/focus.js).
 *   - Nothing on standard output: for SessionStart, Claude Code and Codex would add that text
 *     to the agent's context.
 *   - Always exit code 0: a missing cube must never get in the agent's way.
 *
 * TMONE_URL: the hub's address, for development (default http://localhost:4747).
 */
const { execFileSync } = require('child_process');
const config = require('../src/config');

const FIELDS = ['hook_event_name', 'session_id', 'cwd', 'notification_type', 'agent_id', 'error'];
const SEND_TIMEOUT = 1500;
const LOOKUP_TIMEOUT = 500;  // ps, lsappinfo: never more than this per call, in a hook

/** A command's output, or '' when it fails or takes too long. */
function output(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: LOOKUP_TIMEOUT, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

/**
 * The terminal of this process or of its closest ancestor that has one (`/dev/ttys003`), or ''.
 * `ps` lists every process once: pid, parent, terminal.
 */
function terminalOf(pid, list = output('ps', ['-A', '-o', 'pid=,ppid=,tty='])) {
  const procs = new Map();
  for (const line of list.split('\n')) {
    const [p, parent, tty] = line.trim().split(/\s+/);
    if (p) procs.set(Number(p), { parent: Number(parent), tty });
  }
  for (let at = pid, n = 0; procs.has(at) && n < 12; at = procs.get(at).parent, n++) {
    const { tty } = procs.get(at);
    if (/^ttys\d+$/.test(tty || '')) return `/dev/${tty}`;
  }
  return '';
}

/** The bundle id of the app in front (macOS), or ''. */
function frontApp() {
  const asn = output('lsappinfo', ['front']).trim();
  if (!asn) return '';
  const m = /"CFBundleIdentifier"="([^"]+)"/.exec(output('lsappinfo', ['info', '-only', 'bundleid', asn]));
  return m ? m[1] : '';
}

/**
 * Where a session can be found again: its terminal, and the app it runs in. macOS gives the app's
 * bundle id to what it starts (__CFBundleIdentifier, passed on to the agent and its hooks); otherwise
 * the app in front, where the session was just started.
 */
function whereabouts({ env = process.env, platform = process.platform, pid = process.pid, terminal = terminalOf, front = frontApp } = {}) {
  if (platform !== 'darwin') return {};
  const tty = terminal(pid);
  const app = env.__CFBundleIdentifier || front();
  return { ...(tty ? { tty } : {}), ...(app ? { app } : {}) };
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

/** The fields of a hook's JSON that the hub reads, or null when it isn't a JSON object. */
function pick(body) {
  let ev;
  try { ev = JSON.parse(body); } catch { return null; }
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
  return Object.fromEntries(FIELDS.filter((k) => ev[k] !== undefined).map((k) => [k, ev[k]]));
}

async function send(base, agent, ev) {
  try {
    const r = await fetch(`${base}/hook?agent=${encodeURIComponent(agent)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(SEND_TIMEOUT),
    });
    await r.arrayBuffer();
    return r.ok;
  } catch {
    return false;
  }
}

/** Returns 'sent', 'absent' (no hub: the app isn't running) or 'invalid'. `where`: whereabouts(). */
async function relay({ body, agent = 'other', env = process.env, where = () => whereabouts({ env }) } = {}) {
  let ev = pick(body);
  if (!ev) return 'invalid';
  if (ev.hook_event_name === 'SessionStart') ev = { ...ev, ...where() };
  const base = (env.TMONE_URL || config.BASE).replace(/\/+$/, '');
  return (await send(base, agent, ev)) ? 'sent' : 'absent';
}

async function main(argv) {
  const a = argv.slice(2);
  const i = a.indexOf('--agent');
  await relay({ body: await readStdin(), agent: (i >= 0 && a[i + 1]) || 'other' });
}

if (require.main === module) {
  main(process.argv).catch(() => {}).finally(() => process.exit(0));
}
module.exports = { relay, pick, whereabouts, terminalOf, FIELDS };
