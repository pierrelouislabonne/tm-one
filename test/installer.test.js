'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, execFileSync, spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { run, add, remove, claudeHooks, EVENTS, CODEX_EVENTS, baseUrl } = require('../hooks/installer');
const uninstaller = require('../hooks/uninstall');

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
  for (const f of ['hooks/relay.js', 'hooks/installer.js', 'hooks/uninstall.js', 'hub/server.js', 'src/state.js']) {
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

// ------------------------------------------------------------------ full uninstall
/** A Claude Code and a Codex with the TM-ONE plugin and marketplace, plus someone else's plugin. */
function withPlugins(h) {
  const claude = path.join(h, '.claude');
  fs.mkdirSync(path.join(claude, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tm-one@tm-one': true, 'other@x': true } }));
  fs.writeFileSync(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tm-one@tm-one': [{}], 'tm-one@fork': [{}], 'other@x': [{}] } }));
  fs.writeFileSync(path.join(claude, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'tm-one': {}, x: {} }));
  fs.writeFileSync(path.join(h, '.codex', 'config.toml'), [
    'model = "gpt-5"', '', '[marketplaces.tm-one]', 'source = "/x/tm-one"', '',
    '[plugins."other@x"]', 'enabled = true', '', '[plugins."tm-one@tm-one"]', 'enabled = false', '',
  ].join('\n'));
}

/** A command line that records what it is asked. `fail`: the call that throws, like a failing command. */
function fakeCli({ found = ['claude', 'codex'], fail } = {}) {
  const calls = [];
  return {
    calls,
    find: (t) => (found.includes(t) ? `/fake/bin/${t}` : null),
    exec: (bin, args) => {
      const call = `${path.basename(bin)} ${args.join(' ')}`;
      calls.push(call);
      if (call === fail) throw Object.assign(new Error('Command failed'), { stderr: 'Plugin not found\n' });
      return '';
    },
  };
}

function uninstallAll(h, opts = {}) {
  const out = [];
  const code = run(['uninstall', ...(opts.args || [])], { env: {}, home: h, log: (m) => out.push(m), error: (m) => out.push(m), ...opts });
  return { code, out: out.join('\n') };
}

test('uninstall: finds the TM-ONE plugins and marketplace in Claude Code and Codex, nothing else', () => {
  const h = home();
  withPlugins(h);
  assert.deepEqual(uninstaller.claudePlugins(path.join(h, '.claude')), { ids: ['tm-one@tm-one', 'tm-one@fork'], marketplace: true });
  assert.deepEqual(uninstaller.codexPlugins(path.join(h, '.codex')), { ids: ['tm-one@tm-one'], marketplace: true }, 'a disabled plugin is still installed');
  const bare = home();
  assert.deepEqual(uninstaller.claudePlugins(path.join(bare, '.claude')), { ids: [], marketplace: false });
  assert.deepEqual(uninstaller.codexPlugins(path.join(bare, '.codex')), { ids: [], marketplace: false });
});

test('uninstall: removes the plugins, then the marketplace, with each tool\'s own command line', () => {
  const h = home();
  withPlugins(h);
  const cli = fakeCli();
  const r = uninstallAll(h, { cli });
  assert.equal(r.code, 0);
  assert.deepEqual(cli.calls, [
    'claude plugin uninstall tm-one@tm-one',
    'claude plugin uninstall tm-one@fork',
    'claude plugin marketplace remove tm-one',
    'codex plugin remove tm-one@tm-one',
    'codex plugin marketplace remove tm-one',
  ]);
  assert.match(r.out, /TM-ONE uninstalled/);
  assert.match(r.out, /Codex +plugin tm-one@tm-one, removed/);
  assert.doesNotMatch(r.out, /by hand/);
});

test('uninstall: says what is left to do when a command line is missing or fails', () => {
  const h = home();
  withPlugins(h);
  const cli = fakeCli({ found: ['claude'], fail: 'claude plugin uninstall tm-one@fork' });
  const r = uninstallAll(h, { cli });
  assert.equal(r.code, 0);
  assert.deepEqual(cli.calls, ['claude plugin uninstall tm-one@tm-one', 'claude plugin uninstall tm-one@fork'], 'stops at the first failure');
  assert.match(r.out, /Left to do by hand/);
  assert.match(r.out, /Claude Code: in Claude Code, \/plugins › TM-ONE › Uninstall \(plugin tm-one@fork: Plugin not found\)/);
  assert.match(r.out, /Codex: in Codex, Plugins › TM-ONE › Uninstall \(its command line was not found\)/);
});

test('uninstall --claude, --codex or --project: only hooks, nothing else is touched', () => {
  const h = home();
  withPlugins(h);
  install(h);
  const cli = fakeCli();
  uninstallAll(h, { cli, args: ['--claude'] });
  uninstallAll(h, { cli, args: ['--project', h] });
  assert.deepEqual(cli.calls, []);
  assert.ok(fs.existsSync(path.join(h, '.tm-one', 'app', 'hooks', 'relay.js')));
});

test('uninstall --dry-run: lists the commands and the files, changes nothing', () => {
  const h = home();
  withPlugins(h);
  install(h);
  const cli = fakeCli();
  const r = uninstallAll(h, { cli, args: ['--dry-run'] });
  assert.match(r.out, /Would run: claude plugin uninstall tm-one@tm-one/);
  assert.match(r.out, /Would run: codex plugin marketplace remove tm-one/);
  assert.match(r.out, /Would stop the local hub/);
  assert.deepEqual(cli.calls, []);
  assert.ok(fs.existsSync(path.join(h, '.tm-one', 'app')));
});

test('uninstall: stops the local hub, deletes TM-ONE\'s files, keeps firmware backups and other files', async () => {
  const h = home();
  install(h);
  const data = path.join(h, '.tm-one');
  fs.writeFileSync(path.join(data, 'hub.log'), 'log');
  fs.writeFileSync(path.join(data, 'settings.local.json'), '{}');
  fs.mkdirSync(path.join(data, 'tools'));
  fs.writeFileSync(path.join(data, 'tools', 'arduino-cli'), '');
  fs.mkdirSync(path.join(data, 'backups'));
  fs.writeFileSync(path.join(data, 'backups', 'xiao.bin'), 'flash');
  fs.writeFileSync(path.join(data, 'notes.txt'), 'not TM-ONE\'s');
  const appData = uninstaller.appDataDir({ home: h, env: {} });
  fs.mkdirSync(appData, { recursive: true });
  fs.writeFileSync(path.join(appData, 'setup.json'), '{}');

  // A stand-in for the hub: a node process running a file called server.js.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-fake-hub-'));
  fs.writeFileSync(path.join(dir, 'server.js'), 'setInterval(() => {}, 1000);');
  const hub = spawn(process.execPath, [path.join(dir, 'server.js')], { stdio: 'ignore' });
  const exited = new Promise((resolve) => hub.on('exit', resolve));
  fs.writeFileSync(path.join(data, 'hub.pid'), String(hub.pid));
  try {
    const r = uninstallAll(h, { cli: fakeCli() });
    assert.equal(r.code, 0);
    assert.match(r.out, new RegExp(`Local hub +stopped \\(pid ${hub.pid}\\)`));
    assert.match(r.out, /Kept: .*backups/);
    await exited;
  } finally {
    try { hub.kill(); } catch { /* stopped */ }
  }
  assert.deepEqual(fs.readdirSync(data).sort(), ['backups', 'notes.txt']);
  assert.equal(fs.existsSync(appData), false, 'the desktop app\'s folder');
});

test('uninstall: a stale pid that now belongs to another program is left alone', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-data-'));
  fs.writeFileSync(path.join(data, 'hub.pid'), '4242');
  const killed = [];
  const kill = (pid) => killed.push(pid);
  assert.equal(uninstaller.stopHub(data, { kill, command: () => '/Applications/Safari.app/Contents/MacOS/Safari' }), 0);
  assert.equal(uninstaller.stopHub(data, { kill, command: () => '/usr/local/bin/node /x/.tm-one/app/hub/server.js' }), 4242);
  fs.writeFileSync(path.join(data, 'hub.pid'), 'garbage');
  assert.equal(uninstaller.stopHub(data, { kill, command: () => 'server.js' }), 0);
  assert.deepEqual(killed, [4242]);
});

test('uninstall: the desktop app can keep its own folder, it removes it once quit', () => {
  const h = home();
  const appData = uninstaller.appDataDir({ home: h, env: {} });
  fs.mkdirSync(appData, { recursive: true });
  uninstallAll(h, { cli: fakeCli(), appData: false });
  assert.ok(fs.existsSync(appData));
});

test('uninstall: finds a command line in PATH, or where installers put it', () => {
  const h = home();
  const bin = path.join(h, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'claude'), 'not executable', { mode: 0o644 });
  const env = { PATH: bin };
  assert.equal(uninstaller.findCli('codex', { home: h, env, platform: 'linux' }), path.join(bin, 'codex'));
  const local = path.join(h, '.local', 'bin');
  fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(local, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(uninstaller.findCli('claude', { home: h, env, platform: 'linux' }), path.join(local, 'claude'), 'the native installer\'s place, for an app with a short PATH');
});
