'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { EVENTS } = require('../hooks/installer');
const { localPort } = require('../hooks/relay');

const ROOT = path.join(__dirname, '..');
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const RELAY = path.join(ROOT, 'hooks', 'relay.js');

// ------------------------------------------------------------------ manifests

test('Claude Code plugin: manifest, marketplace and hooks are consistent', () => {
  const m = read('.claude-plugin/plugin.json');
  assert.equal(m.name, 'tm-one');
  assert.equal(m.version, read('package.json').version, 'same version as package.json');
  const h = read(m.hooks);
  assert.ok(h.hooks, 'the hooks file must have a top-level "hooks" key');
  assert.deepEqual(Object.keys(h.hooks).sort(), [...EVENTS].sort(), 'same events as the installer');
  for (const [ev, groups] of Object.entries(h.hooks)) {
    for (const hk of groups.flatMap((g) => g.hooks)) {
      if (ev === 'SessionStart') {
        assert.equal(hk.type, 'command');
        assert.match(hk.command, /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/relay\.js" --agent claude --start$/);
      } else {
        assert.equal(hk.type, 'http');
        assert.equal(hk.url, 'http://localhost:4747/hook?agent=claude');
      }
    }
  }
  const mk = read('.claude-plugin/marketplace.json');
  assert.equal(mk.plugins[0].name, 'tm-one');
  assert.equal(mk.plugins[0].source, './');
});

test('Codex plugin: manifest, marketplace and hooks are consistent', () => {
  const m = read('plugin.json');
  assert.equal(m.name, 'tm-one');
  assert.equal(m.version, read('package.json').version);
  const h = read(m.extensions['com.openai'].hooks);
  const known = ['SessionStart', 'SessionEnd', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit', 'PreToolUse',
    'PermissionRequest', 'PostToolUse', 'PreCompact', 'PostCompact', 'PreModelRequest', 'PostModelRequest', 'Stop', 'Interrupt'];
  for (const [ev, groups] of Object.entries(h.hooks)) {
    assert.ok(known.includes(ev), `${ev} is not a Codex event`);
    for (const hk of groups.flatMap((g) => g.hooks)) {
      assert.equal(hk.type, 'command', 'Codex has no http hooks');
      assert.match(hk.command, /^node \$\{PLUGIN_ROOT\}\/hooks\/relay\.js --agent codex/);
      if (ev === 'SessionEnd' || ev === 'Interrupt') assert.ok(hk.timeout <= 3, 'Codex caps these hooks at 3 s');
    }
  }
  assert.ok(h.hooks.PermissionRequest && h.hooks.Stop && h.hooks.SessionStart);
  const mk = read('.agents/plugins/marketplace.json');
  const p = mk.plugins[0];
  assert.equal(p.name, 'tm-one');
  assert.ok(p.policy.installation && p.policy.authentication && p.category, 'fields required by Codex');
});

test('no hooks/hooks.json: Claude Code and Codex would both load it', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'hooks', 'hooks.json')), false);
});

// ------------------------------------------------------------------ relay

const PORT = 47900 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

test.before(async () => {
  proc = spawn(process.execPath, [path.join(ROOT, 'simulator', 'server.js'), '--port', String(PORT)], { stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${BASE}/api/state`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('the server does not start');
});
test.after(() => proc && proc.kill());

/** Runs the relay the way a hook would: JSON on stdin. */
function relay(args, body, env) {
  return new Promise((resolve) => {
    const p = execFile(process.execPath, [RELAY, ...args], { env: { ...process.env, TMONE_OPEN: '0', ...env } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    p.stdin.end(JSON.stringify(body));
  });
}

test('relay: forwards the Codex event to the cube, writing nothing', async () => {
  const r = await relay(['--agent', 'codex'], { hook_event_name: 'PermissionRequest', session_id: 'cx1', cwd: '/tmp/codex' }, { TMONE_URL: BASE });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '', 'nothing on stdout (SessionStart would add it to the agent context)');
  const state = await (await fetch(`${BASE}/api/state`)).json();
  const s = state.sessions.find((x) => x.key === 'codex:cx1');
  assert.equal(s.state, 'waiting');
  assert.equal(s.agent, 'codex');
});

test('relay: missing cube → still exits 0, silently', async () => {
  const r = await relay(['--agent', 'codex'], { hook_event_name: 'Stop', session_id: 'x' }, { TMONE_URL: 'http://127.0.0.1:9' });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});

test('relay --start: starts the virtual cube if not running, then forwards', async () => {
  const port = PORT + 1;
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-data-'));
  let pid;
  try {
    const r = await relay(['--agent', 'claude', '--start'], { hook_event_name: 'SessionStart', session_id: 'd1', cwd: '/tmp/demo' },
      { TMONE_URL: base, TMONE_DATA_DIR: dataDir });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    pid = Number(fs.readFileSync(path.join(dataDir, 'simulator.pid'), 'utf8'));
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.ok(state.sessions.some((s) => s.key === 'claude:d1'), 'the SessionStart event is not lost');
    // The cube outlives the relay and keeps its settings in TMONE_DATA_DIR.
    await fetch(`${base}/api/mode`, { method: 'POST', body: JSON.stringify({ mode: 'bands' }) });
    assert.equal(read(path.relative(ROOT, path.join(dataDir, 'settings.local.json'))).mode, 'bands');
    // A second start does not launch another server.
    await relay(['--start'], { hook_event_name: 'SessionStart', session_id: 'd2' }, { TMONE_URL: base, TMONE_DATA_DIR: dataDir });
    assert.equal(Number(fs.readFileSync(path.join(dataDir, 'simulator.pid'), 'utf8')), pid);
  } finally {
    if (pid) try { process.kill(pid); } catch { /* already stopped */ }
  }
});

test('relay: never starts a virtual cube for a remote address', () => {
  assert.equal(localPort('http://tm-one.local'), null);
  assert.equal(localPort('http://localhost:4747'), 4747);
  assert.equal(localPort('http://127.0.0.1'), 80);
});
