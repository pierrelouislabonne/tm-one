'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHub } = require('../hub/server');
const { relay, pick, codexOrigin } = require('../hooks/relay');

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

test('relay: tells where a Claude Code session runs (CLAUDE_CODE_ENTRYPOINT), and only for Claude Code', async () => {
  await run(['--agent', 'claude'], { hook_event_name: 'SessionStart', session_id: 'app1', cwd: '/tmp/a' }, { TMONE_URL: BASE, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' });
  assert.equal(hub.tmOne.display().sessions.find((x) => x.key === 'claude:app1').origin, 'claude-desktop');
  // The later events come straight from Claude Code (HTTP hooks), without it: the session keeps it.
  hub.tmOne.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'app1', cwd: '/tmp/a' }, 'claude');
  assert.equal(hub.tmOne.display().sessions.find((x) => x.key === 'claude:app1').origin, 'claude-desktop');
  // A Codex started from a Claude Code session inherits the variable: not its own.
  await run(['--agent', 'codex'], { hook_event_name: 'SessionStart', session_id: 'cx2', cwd: '/tmp/c' },
    { TMONE_URL: BASE, CLAUDE_CODE_ENTRYPOINT: 'cli', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'codex_vscode' });
  assert.equal(hub.tmOne.display().sessions.find((x) => x.key === 'codex:cx2').origin, 'codex_vscode');
});

test('relay: tells where a Codex session runs, from its originator or else from its executable', async () => {
  const origin = (key) => hub.tmOne.display().sessions.find((x) => x.key === key).origin;
  const env = { TMONE_URL: BASE };
  // The Codex app and the extension say it, on every event.
  await relay({ agent: 'codex', body: '{"hook_event_name":"UserPromptSubmit","session_id":"cxa"}', env: { ...env, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex' }, findAncestors: () => assert.fail('not needed') });
  assert.equal(origin('codex:cxa'), 'Codex');
  // The CLI doesn't: at SessionStart, the relay looks at the Codex it runs under.
  const cli = ['/bin/sh', '/opt/homebrew/Caskroom/codex/0.63.0/codex-aarch64-apple-darwin', '-zsh', '/Applications/iTerm.app/Contents/MacOS/iTerm2'];
  await relay({ agent: 'codex', body: '{"hook_event_name":"SessionStart","session_id":"cxc"}', env, findAncestors: async () => cli });
  assert.equal(origin('codex:cxc'), 'codex_cli_rs');
  // Not on other events: one `ps` per session is enough.
  await relay({ agent: 'codex', body: '{"hook_event_name":"PreToolUse","session_id":"cxd"}', env, findAncestors: () => assert.fail('only at SessionStart') });
  assert.equal(origin('codex:cxd'), '');
  // Claude Code never looks at Codex's variable.
  await relay({ agent: 'claude', body: '{"hook_event_name":"SessionStart","session_id":"clx"}', env: { ...env, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex' } });
  assert.equal(origin('claude:clx'), '');
});

test('relay: the Codex executable tells the app, the extension and the CLI apart', () => {
  assert.equal(codexOrigin(['/bin/sh', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex']), 'Codex');
  assert.equal(codexOrigin(['/Users/me/.vscode/extensions/openai.chatgpt-26.1120.50957-darwin-arm64/bin/macos-aarch64/codex']), 'codex_vscode');
  assert.equal(codexOrigin(['/Users/me/.cursor/extensions/openai.chatgpt-1.0.0-darwin-arm64/bin/macos-aarch64/codex']), 'codex_vscode');
  assert.equal(codexOrigin(['/usr/local/lib/node_modules/@openai/codex/vendor/x86_64-apple-darwin/codex/codex', '/usr/local/bin/node']), 'codex_cli_rs');
  assert.equal(codexOrigin(['codex']), 'codex_cli_rs', 'Linux: ps gives the name only');
  // The closest Codex wins: a CLI started in the Codex app's terminal is a CLI.
  assert.equal(codexOrigin(['/bin/sh', '/opt/homebrew/bin/codex', '/bin/zsh', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex']), 'codex_cli_rs');
  assert.equal(codexOrigin(['/bin/zsh', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex-code-mode-host']), '', 'not a Codex session');
  assert.equal(codexOrigin([]), '');
});
