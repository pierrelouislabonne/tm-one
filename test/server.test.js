'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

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

test('no web page: the cube is only shown by the desktop app', async () => {
  for (const p of ['/', '/index.html', '/../package.json']) {
    const r = await fetch(`${BASE}${p}`);
    assert.equal(r.status, 404, p);
    assert.doesNotMatch(r.headers.get('content-type') || '', /html/, p);
  }
});
