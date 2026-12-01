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

test('relay: tells when a session runs in a desktop app, each tool from its own variable', async () => {
  const origin = (key) => hub.tmOne.display().sessions.find((x) => x.key === key).origin;
  await run(['--agent', 'claude'], { hook_event_name: 'SessionStart', session_id: 'app1', cwd: '/tmp/a' }, { TMONE_URL: BASE, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' });
  assert.equal(origin('claude:app1'), 'app');
  // The later events come straight from Claude Code (HTTP hooks), without it: the session keeps it.
  hub.tmOne.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'app1', cwd: '/tmp/a' }, 'claude');
  assert.equal(origin('claude:app1'), 'app');
  // The Codex app says it on every event.
  await run(['--agent', 'codex'], { hook_event_name: 'UserPromptSubmit', session_id: 'cxa', cwd: '/tmp/c' }, { TMONE_URL: BASE, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex' });
  assert.equal(origin('codex:cxa'), 'app');
  // A Codex started from the Claude app inherits Claude's variable: not its own.
  await run(['--agent', 'codex'], { hook_event_name: 'SessionStart', session_id: 'cx2', cwd: '/tmp/c' },
    { TMONE_URL: BASE, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: '' });
  assert.equal(origin('codex:cx2'), '');
  // And the other way round.
  await run(['--agent', 'claude'], { hook_event_name: 'SessionStart', session_id: 'clx', cwd: '/tmp/a' }, { TMONE_URL: BASE, CLAUDE_CODE_ENTRYPOINT: 'cli', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex' });
  assert.equal(origin('claude:clx'), '');
});
