'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { add, remove } = require('../hooks/installer');

const PORT = 47400 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

test.before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'simulator', 'server.js'), '--port', String(PORT)], { stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${BASE}/api/state`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('the server does not start');
});
test.after(() => proc && proc.kill());

const hook = (body) => fetch(`${BASE}/hook?agent=claude`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('the hook replies 200 with an empty body (success for Claude Code)', async () => {
  const r = await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'srv1', cwd: '/tmp/demo' });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '');
  const state = await (await fetch(`${BASE}/api/state`)).json();
  assert.equal(state.global, 'thinking');
});

test('an invalid or huge body breaks nothing', async () => {
  const r = await fetch(`${BASE}/hook`, { method: 'POST', body: 'not json' });
  assert.equal(r.status, 200);
  const huge = { hook_event_name: 'PreToolUse', session_id: 'srv1', cwd: '/tmp/demo', tool_input: { content: 'x'.repeat(3_000_000) } };
  assert.equal((await hook(huge)).status, 200);
});

test('generic /state signal (curl, Codex, Cursor…)', async () => {
  const r = await fetch(`${BASE}/state?s=waiting&agent=codex&session=c1&cwd=/tmp/other`);
  assert.equal(r.status, 200);
  const display = await r.json();
  assert.equal(display.global, 'waiting');
  assert.equal((await fetch(`${BASE}/state?s=whatever`)).status, 400);
});

test('the live stream sends the state and the chime', async () => {
  const ctrl = new AbortController();
  const r = await fetch(`${BASE}/api/stream`, { signal: ctrl.signal });
  const reader = r.body.getReader();
  let text = '';
  const read = (async () => { while (!text.includes('event: sound')) { const { value, done } = await reader.read(); if (done) break; text += Buffer.from(value).toString(); } })();
  await new Promise((res) => setTimeout(res, 100));
  await hook({ hook_event_name: 'PermissionRequest', session_id: 'srv2', cwd: '/tmp/demo2' });
  await Promise.race([read, new Promise((res) => setTimeout(res, 2000))]);
  ctrl.abort();
  assert.match(text, /event: state/);
  assert.match(text, /data: "chime"/);
});

test('a page from another site cannot drive the cube', async () => {
  const r = await fetch(`${BASE}/hook`, { method: 'POST', headers: { Origin: 'https://example.com' }, body: '{}' });
  assert.equal(r.status, 403);
});

test('the cube page is served', async () => {
  const r = await fetch(`${BASE}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /virtual cube/);
  assert.equal((await fetch(`${BASE}/../package.json`)).status, 404);
});

test('installer: adds, keeps other hooks, removes cleanly', () => {
  const existing = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const withHooks = add(existing, 'http://localhost:4747/hook?agent=claude');
  assert.equal(withHooks.model, 'opus');
  assert.equal(withHooks.hooks.Stop.length, 2, 'the existing hook is kept');
  assert.equal(withHooks.hooks.PreToolUse[0].hooks[0].type, 'http');
  const twice = add(withHooks, 'http://tm-one.local/hook');
  assert.equal(twice.hooks.Stop.length, 2, 'no duplicate when reinstalling');
  assert.equal(twice.hooks.Stop[1].hooks[0].url, 'http://tm-one.local/hook');
  assert.deepEqual(remove(twice), existing);
  assert.deepEqual(remove({}), {});
  assert.equal(withHooks.hooks.Stop[1].hooks[0].headers['X-TM-One'], '1');
});

test('installer CLI: backs up, then writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-'));
  const f = path.join(dir, 'settings.json');
  fs.writeFileSync(f, JSON.stringify({ theme: 'dark' }));
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, [path.join(__dirname, '..', 'hooks', 'installer.js'), '--file', f], { stdio: 'pipe' });
  const written = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(written.theme, 'dark');
  assert.ok(written.hooks.UserPromptSubmit);
  assert.ok(fs.readdirSync(dir).some((n) => n.includes('before-tm-one')), 'a backup is created');
  execFileSync(process.execPath, [path.join(__dirname, '..', 'hooks', 'installer.js'), '--file', f, '--uninstall'], { stdio: 'pipe' });
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { theme: 'dark' });
});
