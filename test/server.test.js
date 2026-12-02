'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHub } = require('../hub/server');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-hub-'));
const hub = createHub({ dataDir });
let BASE;

test.before(async () => { BASE = `http://127.0.0.1:${await hub.listen(0)}`; });
test.after(() => hub.close());

const hook = (body) => fetch(`${BASE}/hook?agent=claude`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** A raw request, for headers fetch won't let us set (Host). */
function raw(method, p, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${BASE}${p}`, { method, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
}

test('the hook replies 200 with an empty body (success for Claude Code)', async () => {
  const r = await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'srv1', cwd: '/tmp/demo' });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '');
  const state = await (await fetch(`${BASE}/api/state`)).json();
  assert.equal(state.global, 'thinking');
});

test('Claude Code HTTP hooks tell where the session runs in a header, even for a session not seen starting', async () => {
  const send = (body, entry) => fetch(`${BASE}/hook?agent=claude`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TM-One-Entrypoint': entry }, body: JSON.stringify(body),
  });
  const origin = async (id) => (await (await fetch(`${BASE}/api/state`)).json()).sessions.find((x) => x.key === `claude:${id}`).origin;
  await send({ hook_event_name: 'UserPromptSubmit', session_id: 'hdr1', cwd: '/tmp/demo' }, 'claude-desktop');
  assert.equal(await origin('hdr1'), 'app');
  await send({ hook_event_name: 'UserPromptSubmit', session_id: 'hdr2', cwd: '/tmp/demo' }, 'cli');
  assert.equal(await origin('hdr2'), '');
  await send({ hook_event_name: 'UserPromptSubmit', session_id: 'hdr3', cwd: '/tmp/demo', entrypoint: 'claude-desktop' }, 'cli');
  assert.equal(await origin('hdr3'), 'app', 'the body wins over the header');
});

test('an invalid or huge body breaks nothing', async () => {
  const r = await fetch(`${BASE}/hook`, { method: 'POST', body: 'not json' });
  assert.equal(r.status, 200);
  assert.equal((await fetch(`${BASE}/hook`, { method: 'POST', body: 'null' })).status, 200);
  const huge = { hook_event_name: 'PreToolUse', session_id: 'srv1', cwd: '/tmp/demo', tool_input: { content: 'x'.repeat(3_000_000) } };
  assert.equal((await hook(huge)).status, 200);
});

test('generic /state signal (curl, Cursor…)', async () => {
  const r = await fetch(`${BASE}/state?s=waiting&agent=cursor&session=c1&cwd=/tmp/other`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).global, 'waiting');
  assert.equal((await fetch(`${BASE}/state?s=whatever`)).status, 400);
  assert.equal((await fetch(`${BASE}/state`)).status, 400);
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

test('settings: applied over HTTP or by the app, and saved', async () => {
  const r = await fetch(`${BASE}/api/mode`, { method: 'POST', body: JSON.stringify({ mode: 'bands' }) });
  assert.equal((await r.json()).mode, 'bands');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.local.json'), 'utf8')).mode, 'bands');
  assert.equal(hub.apply('rule', { cwd: '/tmp/demo2', ignore: true }).sessions.find((s) => s.key === 'claude:srv2').tracked, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.local.json'), 'utf8')).rules.ignore, ['/tmp/demo2']);
  assert.equal(hub.apply('mode', { mode: 'nope' }), null);
  assert.equal(hub.apply('track', {}), null, 'no session key');
  assert.equal(hub.apply('unknown', {}), null);
  assert.equal((await fetch(`${BASE}/api/track`, { method: 'POST', body: '{' })).status, 400);
  assert.equal(createHub({ dataDir }).tmOne.mode, 'bands', 'read back by the next hub');
});

test('a page from another site can neither drive the cube nor read the sessions', async () => {
  assert.equal((await fetch(`${BASE}/hook`, { method: 'POST', headers: { Origin: 'https://example.com' }, body: '{}' })).status, 403);
  // <img src="http://localhost:4747/state?s=waiting">: a GET, without Origin
  assert.equal(await raw('GET', '/state?s=waiting&session=img', { 'Sec-Fetch-Site': 'cross-site' }), 403);
  // DNS rebinding: the page's own name now points to 127.0.0.1
  assert.equal(await raw('GET', '/api/state', { Host: 'evil.example:4747' }), 403);
  assert.equal(await raw('GET', '/api/state', { Host: 'localhost:4747' }), 200);
  assert.equal(await raw('GET', '/api/state', { Host: '[::1]:4747', 'Sec-Fetch-Site': 'none' }), 200, 'typed in the address bar');
  const state = await (await fetch(`${BASE}/api/state`)).json();
  assert.equal(state.sessions.some((s) => s.key === 'other:img'), false);
});

test('no web page', async () => {
  for (const p of ['/', '/index.html', '/../package.json']) {
    const r = await fetch(`${BASE}${p}`);
    assert.equal(r.status, 404, p);
    assert.doesNotMatch(r.headers.get('content-type') || '', /html/, p);
  }
});

test('on its own (node hub/server.js): listens, and keeps its settings in TMONE_DATA_DIR', async () => {
  const port = 47400 + Math.floor(Math.random() * 500);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-cli-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js'), '--port', String(port)],
    { stdio: 'ignore', env: { ...process.env, TMONE_DATA_DIR: dir } });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/api/state`)).ok; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.ok(up, 'the server starts');
    await fetch(`http://127.0.0.1:${port}/api/mode`, { method: 'POST', body: JSON.stringify({ mode: 'bands' }) });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.local.json'), 'utf8')).mode, 'bands');
  } finally {
    proc.kill();
  }
});
