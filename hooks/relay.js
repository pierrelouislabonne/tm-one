#!/usr/bin/env node
'use strict';
/**
 * TM-ONE relay: reads a hook's JSON on standard input and sends it to the cube.
 *
 *   node hooks/relay.js --agent codex            → POST http://localhost:4747/hook?agent=codex
 *   node hooks/relay.js --agent claude --start   → first starts the local hub if it isn't running
 *   node hooks/relay.js --agent codex --url http://tm-one.local   → to another address
 *
 * Used by tools without HTTP hooks (Codex), and by SessionStart in both plugins.
 *
 * Rules:
 *   - Nothing on standard output: for SessionStart, Claude Code and Codex would add that text
 *     to the agent's context.
 *   - Always exit code 0: a missing cube must never get in the agent's way.
 *
 * Environment variables:
 *   TMONE_URL        cube address when --url is not given (default http://localhost:4747)
 *   TMONE_DATA_DIR   folder for the local hub's settings and log (default ~/.tm-one)
 *
 * Nothing is ever opened in a browser: the cube is shown by the desktop app only.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', 'simulator', 'server.js');
const SEND_TIMEOUT = 1500;
const START_TIMEOUT = 4000;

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

async function send(base, agent, body) {
  try {
    const r = await fetch(`${base}/hook?agent=${encodeURIComponent(agent)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body || '{}',
      signal: AbortSignal.timeout(SEND_TIMEOUT),
    });
    await r.arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

async function isUp(base) {
  try { return (await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(500) })).ok; } catch { return false; }
}

/** The local hub is only started for a local address. */
function localPort(base) {
  try {
    const u = new URL(base);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
    return Number(u.port) || 80;
  } catch { return null; }
}

/**
 * Starts the local hub in the background (it outlives the session) and waits for it to answer.
 * `execPath`: the desktop app passes its own Electron binary, with ELECTRON_RUN_AS_NODE=1 in `env`.
 */
async function startCube(base, port, env = process.env, execPath = process.execPath) {
  const dataDir = env.TMONE_DATA_DIR || path.join(os.homedir(), '.tm-one');
  fs.mkdirSync(dataDir, { recursive: true });
  const logFile = fs.openSync(path.join(dataDir, 'simulator.log'), 'a');
  const p = spawn(execPath, [SERVER, '--port', String(port)], {
    detached: true,
    stdio: ['ignore', logFile, logFile],
    env: { ...env, TMONE_DATA_DIR: dataDir },
  });
  p.on('error', () => {});
  p.unref();
  fs.closeSync(logFile);
  fs.writeFileSync(path.join(dataDir, 'simulator.pid'), String(p.pid));
  const deadline = Date.now() + START_TIMEOUT;
  while (Date.now() < deadline) {
    if (await isUp(base)) return true;
    await sleep(100);
  }
  return false;
}

async function relay({ body, agent = 'claude', start = false, url, env = process.env }) {
  const base = (url || env.TMONE_URL || 'http://localhost:4747').replace(/\/+$/, '');
  if (await send(base, agent, body)) return 'sent';
  const port = start ? localPort(base) : null;
  if (port === null) return 'absent';
  // Two sessions may start at the same time: the second finds the port taken, which is fine.
  if (!(await isUp(base)) && !(await startCube(base, port, env))) return 'absent';
  return (await send(base, agent, body)) ? 'started' : 'absent';
}

async function main(argv) {
  const a = argv.slice(2);
  const val = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  const body = await readStdin();
  await relay({ body, agent: val('--agent') || 'claude', url: val('--url'), start: a.includes('--start') });
}

if (require.main === module) {
  main(process.argv).catch(() => {}).finally(() => process.exit(0));
}
module.exports = { relay, localPort, startCube, isUp };
