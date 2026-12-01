'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { run, add, remove, claudeHooks, EVENTS, CODEX_EVENTS, baseUrl } = require('../hooks/installer');

const ROOT = path.join(__dirname, '..');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const hooksOf = (config, ev) => (config.hooks[ev] || []).flatMap((g) => g.hooks);

/** A fake home folder. `tools` lists the config folders that exist in it. */
function home(tools = ['.claude', '.codex']) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-home-'));
  for (const t of tools) fs.mkdirSync(path.join(h, t));
  return h;
}

function install(h, args = [], env = {}) {
  const out = [];
  const err = [];
  const code = run(args, { env, home: h, log: (s) => out.push(s), error: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const FOREIGN = { type: 'command', command: 'echo mine' };

test('add / remove: other settings and hooks are kept, no duplicates', () => {
  const existing = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const hooks = claudeHooks({ relay: '/x/relay.js' });
  const once = add(existing, hooks);
  assert.equal(once.model, 'opus');
  assert.equal(once.hooks.Stop.length, 2, 'the existing hook is kept');
  assert.equal(add(once, hooks).hooks.Stop.length, 2, 'no duplicate when reinstalling');
  assert.deepEqual(remove(add(once, hooks)), existing);
  assert.deepEqual(remove({}), {});
});

test('CLI: installs in the home folder, then uninstalls', () => {
  const h = home();
  const cli = path.join(ROOT, 'hooks', 'installer.js');
  const env = { ...process.env, HOME: h, USERPROFILE: h, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', TMONE_DATA_DIR: '' };
  const out = execFileSync(process.execPath, [cli, 'install'], { env, encoding: 'utf8' });
  assert.match(out, /TM-ONE installed/);
  assert.ok(readJson(path.join(h, '.claude', 'settings.json')).hooks.UserPromptSubmit);
  assert.ok(readJson(path.join(h, '.codex', 'hooks.json')).hooks.PermissionRequest);
  execFileSync(process.execPath, [path.join(h, '.tm-one', 'app', 'hooks', 'installer.js'), 'uninstall'], { env, encoding: 'utf8' });
  assert.deepEqual(readJson(path.join(h, '.claude', 'settings.json')), {});
  assert.equal(fs.existsSync(path.join(h, '.tm-one', 'app')), false, 'uninstalling from the copy removes it');
});

test('install: Claude Code gets HTTP hooks, SessionStart goes through the copied relay', () => {
  const h = home();
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [FOREIGN] }] } }));
  const r = install(h);
  assert.equal(r.code, 0, r.err);

  const relay = path.join(h, '.tm-one', 'app', 'hooks', 'relay.js');
  const c = readJson(path.join(h, '.claude', 'settings.json'));
  assert.equal(c.model, 'opus', 'other settings are kept');
  assert.deepEqual(hooksOf(c, 'Stop')[0], FOREIGN, 'other hooks are kept');
  assert.deepEqual(Object.keys(c.hooks).sort(), [...EVENTS].sort());
  for (const ev of EVENTS) {
    const mine = hooksOf(c, ev).filter((x) => x.command !== FOREIGN.command);
    assert.equal(mine.length, 1, `${ev}: one TM-ONE hook`);
    if (ev === 'SessionStart') {
      assert.equal(mine[0].command, `node "${relay}" --agent claude --start`);
    } else {
      assert.equal(mine[0].type, 'http');
      assert.equal(mine[0].url, 'http://localhost:4747/hook?agent=claude');
      assert.ok('X-TM-One' in mine[0].headers);
    }
  }
  assert.ok(fs.readdirSync(path.join(h, '.claude')).some((f) => f.startsWith('settings.json.before-tm-one-')), 'backup');
});

test('install: Codex gets command hooks to the relay, within its timeouts', () => {
  const h = home();
  install(h);
  const relay = path.join(h, '.tm-one', 'app', 'hooks', 'relay.js');
  const c = readJson(path.join(h, '.codex', 'hooks.json'));
  assert.deepEqual(Object.keys(c.hooks).sort(), [...CODEX_EVENTS].sort());
  for (const ev of CODEX_EVENTS) {
    const [hk] = hooksOf(c, ev);
    assert.equal(hk.type, 'command', 'Codex has no http hooks');
    assert.equal(hk.command, `node "${relay}" --agent codex${ev === 'SessionStart' ? ' --start' : ''}`);
    if (ev === 'SessionEnd' || ev === 'Interrupt') assert.ok(hk.timeout <= 3, 'Codex caps these hooks at 3 s');
  }
});

test('install: copies everything the relay and the local hub need, and no web page', () => {
  const h = home();
  const stale = path.join(h, '.tm-one', 'app', 'simulator');
  fs.mkdirSync(path.join(stale, 'public'), { recursive: true });  // left by a version before the rename to hub/
  install(h);
  const app = path.join(h, '.tm-one', 'app');
  for (const f of ['hooks/relay.js', 'hooks/installer.js', 'hub/server.js', 'src/state.js']) {
    assert.ok(fs.existsSync(path.join(app, f)), f);
  }
  assert.equal(fs.existsSync(stale), false);
});

test('install twice: no duplicate hooks, unchanged files are left alone', () => {
  const h = home();
  install(h);
  const before = fs.readdirSync(path.join(h, '.codex')).length;
  const r = install(h);
  assert.match(r.out, /unchanged/);
  assert.equal(fs.readdirSync(path.join(h, '.codex')).length, before, 'no new backup');
  const c = readJson(path.join(h, '.claude', 'settings.json'));
  for (const ev of EVENTS) assert.equal(hooksOf(c, ev).length, 1, ev);
});

test('install replaces the hooks of the older installer (HTTP SessionStart)', () => {
  const h = home(['.claude']);
  const old = { type: 'http', url: 'http://localhost:4747/hook?agent=claude', timeout: 2, headers: { 'X-TM-One': '1' } };
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [old] }] } }));
  install(h);
  const [hk, ...rest] = hooksOf(readJson(path.join(h, '.claude', 'settings.json')), 'SessionStart');
  assert.equal(rest.length, 0);
  assert.equal(hk.type, 'command');
});

test('install: only the tools found, or the ones asked for', () => {
  const h = home(['.codex']);
  install(h);
  assert.ok(fs.existsSync(path.join(h, '.codex', 'hooks.json')));
  assert.equal(fs.existsSync(path.join(h, '.claude', 'settings.json')), false, 'Claude Code not found: left alone');

  const h2 = home([]);
  const r = install(h2);
  assert.equal(r.code, 1);
  assert.match(r.err, /--claude and\/or --codex/);
  assert.equal(install(h2, ['--claude']).code, 0);
  assert.ok(fs.existsSync(path.join(h2, '.claude', 'settings.json')));
  assert.equal(fs.existsSync(path.join(h2, '.codex', 'hooks.json')), false);
});

test('install --url: everything goes to the real cube', () => {
  assert.equal(baseUrl('http://tm-one.local/hook?agent=claude'), 'http://tm-one.local', 'older form accepted');
  assert.equal(baseUrl('http://tm-one.local/'), 'http://tm-one.local');
  const h = home();
  install(h, ['--url', 'http://tm-one.local']);
  const c = readJson(path.join(h, '.claude', 'settings.json'));
  assert.equal(hooksOf(c, 'Stop')[0].url, 'http://tm-one.local/hook?agent=claude');
  assert.match(hooksOf(c, 'SessionStart')[0].command, /--agent claude --url http:\/\/tm-one\.local --start$/);
  const x = readJson(path.join(h, '.codex', 'hooks.json'));
  assert.match(hooksOf(x, 'Stop')[0].command, /--agent codex --url http:\/\/tm-one\.local$/);
});

test('install --project: the project files, not the user ones', () => {
  const h = home();
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-project-'));
  install(h, ['--project', p]);
  assert.ok(fs.existsSync(path.join(p, '.claude', 'settings.json')));
  assert.ok(fs.existsSync(path.join(p, '.codex', 'hooks.json')));
  assert.equal(fs.existsSync(path.join(h, '.claude', 'settings.json')), false);
});

test('--dry-run writes nothing', () => {
  const h = home();
  const r = install(h, ['--dry-run']);
  assert.equal(r.code, 0);
  assert.match(r.out, /"hooks"/);
  assert.equal(fs.existsSync(path.join(h, '.tm-one')), false);
  assert.equal(fs.existsSync(path.join(h, '.claude', 'settings.json')), false);
});

test('a broken settings file stops the run before anything is written', () => {
  const h = home();
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), '{ broken');
  const r = install(h);
  assert.equal(r.code, 1);
  assert.match(r.err, /Cannot read/);
  assert.equal(fs.existsSync(path.join(h, '.codex', 'hooks.json')), false);
  assert.equal(fs.existsSync(path.join(h, '.tm-one')), false);
});

test('uninstall: removes only the TM-ONE hooks, and the copied files', () => {
  const h = home();
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [FOREIGN] }] } }));
  install(h);
  const r = install(h, ['uninstall']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readJson(path.join(h, '.claude', 'settings.json')), { hooks: { Stop: [{ hooks: [FOREIGN] }] } });
  assert.equal(fs.existsSync(path.join(h, '.codex', 'hooks.json')), false, 'a hooks.json that only held TM-ONE goes away');
  assert.equal(fs.existsSync(path.join(h, '.tm-one', 'app')), false);
  assert.match(install(h, ['uninstall']).out, /nothing to remove/);
});

test('uninstall --codex keeps the copy that Claude Code still uses', () => {
  const h = home();
  install(h);
  install(h, ['uninstall', '--codex']);
  assert.equal(fs.existsSync(path.join(h, '.codex', 'hooks.json')), false);
  assert.ok(fs.existsSync(path.join(h, '.claude', 'settings.json')));
  assert.ok(fs.existsSync(path.join(h, '.tm-one', 'app', 'hooks', 'relay.js')));
});

test('the copied relay starts the copied local hub', async () => {
  const h = home();
  install(h);
  const port = 48500 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = path.join(h, '.tm-one');
  const relay = path.join(dataDir, 'app', 'hooks', 'relay.js');
  let pid;
  try {
    await new Promise((resolve) => {
      const p = execFile(process.execPath, [relay, '--agent', 'codex', '--url', base, '--start'],
        { env: { ...process.env, TMONE_DATA_DIR: dataDir } }, resolve);
      p.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'cp1', cwd: '/tmp/x' }));
    });
    pid = Number(fs.readFileSync(path.join(dataDir, 'hub.pid'), 'utf8'));
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.ok(state.sessions.some((s) => s.key === 'codex:cp1'));
  } finally {
    if (pid) try { process.kill(pid); } catch { /* already stopped */ }
  }
});

test('bin: npx runs the installer', () => {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  assert.equal(pkg.bin['tm-one'], 'hooks/installer.js');
  assert.match(fs.readFileSync(path.join(ROOT, pkg.bin['tm-one']), 'utf8'), /^#!\/usr\/bin\/env node/);
});
