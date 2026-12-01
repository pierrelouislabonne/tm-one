'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHub } = require('../hub/server');
const { relay, pick } = require('../hooks/relay');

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

test('relay: no hub → still exits 0, silently', async () => {
  const r = await run(['--agent', 'codex'], { hook_event_name: 'Stop', session_id: 'x' }, { TMONE_URL: 'http://127.0.0.1:9' });
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
  const s = await run(['--agent', 'codex', '--start'], { hook_event_name: 'SessionStart', session_id: 'x' }, { TMONE_URL: 'http://127.0.0.1:9', TMONE_APP: '' });
  assert.deepEqual(s, { code: 0, stdout: '', stderr: '' }, 'no app to open: nothing more');
});

test('relay --start: opens the app when its hub doesn\'t answer, then forwards', async () => {
  const other = createHub({ dataDir: tmp() });
  const port = 48900 + Math.floor(Math.random() * 90);
  const opened = [];
  try {
    const env = { TMONE_URL: `http://127.0.0.1:${port}`, TMONE_APP: '/Applications/TM-ONE.app' };
    const body = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'st1', cwd: '/tmp/s', prompt: 'x' });
    // The "app" starts its hub a little later, as the real one does.
    const open = (app) => { opened.push(app); setTimeout(() => other.listen(port), 200); };
    assert.equal(await relay({ body, agent: 'claude', start: true, env, open }), 'started');
    assert.deepEqual(opened, ['/Applications/TM-ONE.app']);
    assert.ok(other.tmOne.sessions.has('claude:st1'), 'the SessionStart event is not lost');
    assert.equal(await relay({ body, agent: 'claude', start: true, env, open }), 'sent', 'already running: not opened again');
    assert.equal(opened.length, 1);
    assert.equal(await relay({ body, agent: 'claude', env: { TMONE_URL: 'http://127.0.0.1:9', TMONE_APP: '/x' }, open }), 'absent', 'without --start');
    assert.equal(opened.length, 1);
  } finally {
    await other.close();
  }
});
