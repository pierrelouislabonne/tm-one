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
  const e = await fetch(`${BASE}/state?s=error&agent=cursor&session=c2`);
  assert.equal((await e.json()).global, 'error', 'another tool can report an error');
  await fetch(`${BASE}/state?s=end&agent=cursor&session=c2`);
  assert.equal((await fetch(`${BASE}/state?s=whatever`)).status, 400);
  assert.equal((await fetch(`${BASE}/state`)).status, 400);
});

test('settings: changed by the app, saved, and read back by the next hub', async () => {
  assert.equal(hub.apply('mode', { mode: 'bands' }).mode, 'bands');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.local.json'), 'utf8')).mode, 'bands');
  await hook({ hook_event_name: 'PermissionRequest', session_id: 'srv2', cwd: '/tmp/demo2' });
  assert.equal(hub.apply('rule', { cwd: '/tmp/demo2', ignore: true }).sessions.find((s) => s.key === 'claude:srv2').tracked, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.local.json'), 'utf8')).rules.ignore, ['/tmp/demo2']);
  assert.equal(hub.apply('mode', { mode: 'nope' }), null);
  assert.equal(hub.apply('track', {}), null, 'no session key');
  assert.equal(hub.apply('unknown', {}), null);
  assert.equal(createHub({ dataDir }).tmOne.mode, 'bands', 'read back by the next hub');
  // Several cubes: the app names them, puts a session on one, and sets each one's mode.
  assert.deepEqual(hub.apply('cubes', { ids: ['desk'] }).cubes.map((c) => c.id), ['desk']);
  assert.equal(hub.apply('assign', { key: 'claude:srv1', cube: 'desk' }).sessions.find((s) => s.key === 'claude:srv1').cube, 'desk');
  assert.equal(hub.apply('cube-mode', { id: 'desk', mode: 'bands' }).cubes[0].mode, 'bands');
  assert.equal(hub.apply('cube-magnet', { id: 'desk', on: true }).cubes[0].magnet, true);
  hub.tmOne.hook({ session_id: 'fresh', hook_event_name: 'UserPromptSubmit', cwd: '/tmp/fresh' }, 'claude');
  assert.equal(hub.tmOne.display().sessions.find((s) => s.key === 'claude:fresh').cube, 'desk', 'a new session goes on the magnet cube');
  assert.equal(hub.apply('cube-magnet', { id: 'kitchen', on: true }), null);
  assert.equal(hub.apply('cube-magnet', { id: 'desk', on: false }).cubes[0].magnet, false);
  assert.equal(hub.apply('assign', { key: 'claude:srv1', cube: 'kitchen' }), null, 'a cube the app never named');
  assert.equal(hub.apply('cubes', { ids: 'desk' }), null);
  assert.deepEqual(createHub({ dataDir }).tmOne.display().cubes.map((c) => [c.id, c.mode]), [['desk', 'bands']], 'the cubes\' modes are kept');
  assert.equal(hub.apply('assign', { key: 'claude:srv1', cube: null }).sessions.find((s) => s.key === 'claude:srv1').cube, '');
  assert.equal((await fetch(`${BASE}/api/mode`, { method: 'POST', body: '{"mode":"priority"}' })).status, 405, 'not over HTTP: only the app changes them');
});

test('the log: one line per change of state', async () => {
  const lines = [];
  const h = createHub({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-hub-')), log: (l) => lines.push(l) });
  h.tmOne.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'l1', cwd: '/tmp/proj' });
  h.tmOne.hook({ hook_event_name: 'PreToolUse', session_id: 'l1', cwd: '/tmp/proj' });
  h.tmOne.signal({ agent: 'cursor', session: 'x', state: 'done', source: 'signal' });
  await h.close();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^claude +proj +→ thinking {2}\(UserPromptSubmit\)$/);
  assert.match(lines[1], /^cursor +→ done {2}\(signal\)$/);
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
  fs.writeFileSync(path.join(dir, 'settings.local.json'), JSON.stringify({ mode: 'bands' }));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js'), '--port', String(port)],
    { stdio: 'ignore', env: { ...process.env, TMONE_DATA_DIR: dir } });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/api/state`)).ok; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.ok(up, 'the server starts');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).mode, 'bands');
  } finally {
    proc.kill();
  }
});
