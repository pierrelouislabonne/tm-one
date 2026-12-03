'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHub } = require('../hub/server');
const { relay, pick, whereabouts, terminalOf } = require('../hooks/relay');

const RELAY = path.join(__dirname, '..', 'hooks', 'relay.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-relay-'));

let hub;
let BASE;
test.before(async () => {
  hub = createHub({ dataDir: tmp() });
  BASE = `http://127.0.0.1:${await hub.listen(0)}`;
});
test.after(() => hub.close());

/** Runs the relay the way a hook does: JSON on stdin. */
function run(args, body, env) {
  return new Promise((resolve) => {
    const p = execFile(process.execPath, [RELAY, ...args], { env: { ...process.env, ...env } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    p.stdin.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

test('relay: forwards the Codex event to the hub, writing nothing', async () => {
  const r = await run(['--agent', 'codex'], { hook_event_name: 'PermissionRequest', session_id: 'cx1', cwd: '/tmp/codex' }, { TMONE_URL: BASE });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '', 'nothing on stdout (SessionStart would add it to the agent context)');
  const s = hub.tmOne.display().sessions.find((x) => x.key === 'codex:cx1');
  assert.equal(s.state, 'waiting');
  assert.equal(s.agent, 'codex');
});

test('relay: only the fields the hub reads leave the hook', () => {
  const ev = {
    hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '/x', agent_id: 'a', notification_type: 'n',
    prompt: 'my secret plan', tool_input: { content: 'code' }, tool_response: 'output', transcript_path: '/t',
  };
  assert.deepEqual(pick(JSON.stringify(ev)), { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '/x', notification_type: 'n', agent_id: 'a' });
  assert.equal(pick('not json'), null);
  assert.equal(pick('[1]'), null);
  assert.equal(pick(''), null);
});

test('relay: the app quit (no hub) → still exits 0, silently, at once', async () => {
  const t0 = Date.now();
  const r = await run(['--agent', 'codex'], { hook_event_name: 'Stop', session_id: 'x' }, { TMONE_URL: 'http://127.0.0.1:9' });
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
  assert.ok(Date.now() - t0 < 1500, 'no waiting for an app that isn\'t there');
  assert.equal(await relay({ body: '{"session_id":"x"}', env: { TMONE_URL: 'http://127.0.0.1:9' } }), 'absent');
  assert.equal(await relay({ body: 'nope', env: { TMONE_URL: BASE } }), 'invalid');
});

test('relay: hooks written by an earlier version (--start) still work', async () => {
  const r = await run(['--agent', 'claude', '--start'], { hook_event_name: 'SessionStart', session_id: 'old1', cwd: '/tmp/o' }, { TMONE_URL: BASE });
  assert.equal(r.code, 0);
  assert.equal(hub.tmOne.sessions.get('claude:old1').state, 'idle');
});

test('relay: at SessionStart, where the session can be found again; no lookup on other events', async () => {
  const where = () => ({ tty: '/dev/ttys007', app: 'com.apple.Terminal' });
  await relay({ body: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'w1', cwd: '/tmp/w' }), agent: 'codex', env: { TMONE_URL: BASE }, where });
  const s = hub.tmOne.display().sessions.find((x) => x.key === 'codex:w1');
  assert.deepEqual([s.tty, s.app], ['/dev/ttys007', 'com.apple.Terminal']);
  let asked = 0;
  await relay({ body: JSON.stringify({ hook_event_name: 'Stop', session_id: 'w1' }), agent: 'codex', env: { TMONE_URL: BASE }, where: () => { asked += 1; return {}; } });
  assert.equal(asked, 0);
});

test('relay: the app macOS names, else the one in front; the terminal of the closest ancestor that has one', () => {
  const terminal = () => '/dev/ttys002';
  assert.deepEqual(whereabouts({ platform: 'darwin', env: { __CFBundleIdentifier: 'com.googlecode.iterm2' }, terminal, front: () => 'com.other' }),
    { tty: '/dev/ttys002', app: 'com.googlecode.iterm2' });
  assert.deepEqual(whereabouts({ platform: 'darwin', env: {}, terminal: () => '', front: () => 'com.apple.Terminal' }), { app: 'com.apple.Terminal' });
  assert.deepEqual(whereabouts({ platform: 'linux', env: { __CFBundleIdentifier: 'x' } }), {}, 'macOS only');
  const ps = ' 1 0 ??\n 10 1 ttys004\n 20 10 ??\n 30 20 ??\n';
  assert.equal(terminalOf(30, ps), '/dev/ttys004', 'a hook started without a terminal of its own');
  assert.equal(terminalOf(1, ps), '');
  assert.equal(terminalOf(30, ''), '', 'ps failed');
});
