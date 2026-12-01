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
 *   - Nothing on standard output: for SessionStart, Claude Code and Codex would add that text
 *     to the agent's context.
 *   - Always exit code 0: a missing cube must never get in the agent's way.
 *
 * Environment variables:
 *   TMONE_URL                the hub's address, for development (default http://localhost:4747)
 *   CLAUDE_CODE_ENTRYPOINT   set by Claude Code: where the session runs (cli, claude-vscode,
 *                            claude-desktop…). Sent along as `entrypoint`, for Claude Code only:
 *                            a Codex started from a Claude Code session inherits it too.
 *   CODEX_INTERNAL_ORIGINATOR_OVERRIDE   set by the Codex app (Codex) and the VS Code extension
 *                            (codex_vscode), not by the CLI. Sent as `entrypoint` for Codex. Without
 *                            it, at SessionStart, the relay looks at the Codex executable it runs
 *                            under instead.
 */
const { execFile } = require('child_process');
const config = require('../src/config');

const FIELDS = ['hook_event_name', 'session_id', 'cwd', 'notification_type', 'agent_id'];
const SEND_TIMEOUT = 1500;
const MAX_ENTRYPOINT = 40;

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

/** The executables this process runs under, closest first: one `ps` (macOS, Linux), [] elsewhere. */
function ancestors() {
  if (process.platform === 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,ppid=,comm='], { timeout: 1000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      const procs = new Map();
      for (const line of stdout.split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), comm: m[3].trim() });
      }
      const out = [];
      for (let pid = process.ppid, i = 0; pid > 1 && procs.has(pid) && i < 12; i += 1) {
        out.push(procs.get(pid).comm);
        pid = procs.get(pid).ppid;
      }
      resolve(out);
    });
  });
}

/**
 * Where a Codex session runs, from the path of the Codex executable among `paths`, in the words
 * Codex itself uses: Codex (the app), codex_vscode (the extension), codex_cli_rs (the CLI).
 */
function codexOrigin(paths) {
  const codex = paths.find((p) => /(^|[\\/])codex(-(aarch64|x86_64)[\w-]*)?(\.exe)?$/i.test(p));
  if (!codex) return '';
  if (/\.app\/Contents\//.test(codex)) return 'Codex';
  if (/[\\/]extensions[\\/]openai\.chatgpt-/.test(codex)) return 'codex_vscode';
  return 'codex_cli_rs';
}

/** Where the session runs, or '' when unknown. Each tool only reads its own variable: they inherit each other's. */
async function entrypoint(agent, ev, env, findAncestors) {
  if (agent === 'claude') return env.CLAUDE_CODE_ENTRYPOINT || '';
  if (agent !== 'codex') return '';
  if (env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE) return env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
  return ev.hook_event_name === 'SessionStart' ? codexOrigin(await findAncestors()) : '';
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

/** Returns 'sent', 'absent' (no hub: the app isn't running) or 'invalid'. */
async function relay({ body, agent = 'other', env = process.env, findAncestors = ancestors } = {}) {
  const ev = pick(body);
  if (!ev) return 'invalid';
  const origin = await entrypoint(agent, ev, env, findAncestors);
  if (origin) ev.entrypoint = String(origin).slice(0, MAX_ENTRYPOINT);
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
module.exports = { relay, pick, codexOrigin, FIELDS };
