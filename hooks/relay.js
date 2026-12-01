#!/usr/bin/env node
'use strict';
/**
 * TM-ONE relay: reads a hook's JSON on standard input and sends the hub what it needs of it.
 *
 *   node hooks/relay.js --agent codex            → POST http://localhost:4747/hook?agent=codex
 *   node hooks/relay.js --agent claude --start   → opens the TM-ONE app first if it isn't running
 *
 * Used by every Codex hook (Codex has no HTTP hooks), and by SessionStart in both tools
 * (Claude Code only runs commands there): a new session opens the app, which runs the hub.
 *
 * Rules:
 *   - Only the fields the hub reads are sent: a hook's JSON also holds the prompt and the
 *     tools' inputs and outputs.
 *   - Nothing on standard output: for SessionStart, Claude Code and Codex would add that text
 *     to the agent's context.
 *   - Always exit code 0: a missing cube must never get in the agent's way.
 *
 * Environment variables:
 *   TMONE_APP   the TM-ONE app (macOS) that --start opens, set by hooks/tm-one-node
 *   TMONE_URL   the hub's address, for development (default http://localhost:4747)
 */
const { spawn } = require('child_process');
const config = require('../src/config');

const FIELDS = ['hook_event_name', 'session_id', 'cwd', 'notification_type', 'agent_id'];
const SEND_TIMEOUT = 1500;
const START_TIMEOUT = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function isUp(base) {
  try { return (await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(500) })).ok; } catch { return false; }
}

/** Opens the app in the background, without its window (macOS). */
function openApp(app) {
  const p = spawn('open', ['-g', '-a', app, '--args', '--hidden'], { detached: true, stdio: 'ignore' });
  p.on('error', () => {});
  p.unref();
}

/** Opens the app and waits for its hub to answer. `open`: how, replaced in tests. */
async function startApp(base, app, open = openApp) {
  if (!app) return false;
  open(app);
  const deadline = Date.now() + START_TIMEOUT;
  while (Date.now() < deadline) {
    if (await isUp(base)) return true;
    await sleep(100);
  }
  return false;
}

/** Returns 'sent', 'started' (after opening the app), 'absent' or 'invalid'. */
async function relay({ body, agent = 'other', start = false, env = process.env, open } = {}) {
  const ev = pick(body);
  if (!ev) return 'invalid';
  const base = (env.TMONE_URL || config.BASE).replace(/\/+$/, '');
  if (await send(base, agent, ev)) return 'sent';
  if (!start || !(await startApp(base, env.TMONE_APP, open))) return 'absent';
  return (await send(base, agent, ev)) ? 'started' : 'absent';
}

async function main(argv) {
  const a = argv.slice(2);
  const i = a.indexOf('--agent');
  const body = await readStdin();
  await relay({ body, agent: (i >= 0 && a[i + 1]) || 'other', start: a.includes('--start') });
}

if (require.main === module) {
  main(process.argv).catch(() => {}).finally(() => process.exit(0));
}
module.exports = { relay, pick, isUp, FIELDS };
