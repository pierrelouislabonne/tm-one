'use strict';
// The desktop app's logic, without Electron or serialport: both are only loaded by the app itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const usb = require('../desktop/lib/usb');
const agents = require('../desktop/lib/agents');
const hub = require('../desktop/lib/hub');
const icon = require('../desktop/lib/icon');
const link = require('../desktop/lib/link');
const setup = require('../desktop/lib/setup');
const core = require('../desktop/lib/core');
const { EventEmitter } = require('node:events');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-desktop-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ usb
test('usb: finds an Espressif board, whatever the vendor id spelling', () => {
  const ports = [
    { path: '/dev/tty.Bluetooth-Incoming-Port' },
    { path: '/dev/tty.usbserial-1', vendorId: '0403', productId: '6001' },
    { path: '/dev/tty.usbmodem2101', vendorId: '303a', productId: '1001', manufacturer: 'Espressif' },
  ];
  assert.equal(usb.findCube(ports).path, '/dev/tty.usbmodem2101');
  assert.equal(usb.findCube([{ path: 'COM3', vendorId: '303A' }]).path, 'COM3');
  assert.equal(usb.findCube([{ path: '/dev/ttyACM0', vendorId: '0x303a' }]).path, '/dev/ttyACM0');
  assert.equal(usb.findCube(ports.slice(0, 2)), null);
  assert.equal(usb.findCube(undefined), null);
});

test('usb: a board named TM-ONE wins over any other ESP32', () => {
  const cube = usb.findCube([
    { path: '/dev/tty.usbmodem1', vendorId: '303a', manufacturer: 'Espressif' },
    { path: '/dev/tty.usbmodem2', vendorId: '303a', manufacturer: 'TM-ONE' },
  ]);
  assert.equal(cube.path, '/dev/tty.usbmodem2');
  assert.deepEqual(usb.describe(cube), { path: '/dev/tty.usbmodem2', name: 'tty.usbmodem2', named: true, vendorId: '303a', productId: '0000' });
});

test('usb: reports the first check, then each plug and unplug', async () => {
  const board = { path: '/dev/tty.usbmodem2101', vendorId: '303a' };
  const sequence = [[], [], [board], [board], []];
  let i = 0;
  const events = [];
  const w = usb.watch({
    interval: 5,
    list: async () => sequence[Math.min(i++, sequence.length - 1)],
    onChange: (cube, before, initial) => events.push([cube && cube.name, before && before.name, initial]),
  });
  await wait(100);
  w.stop();
  assert.deepEqual(events, [
    [null, null, true],
    ['tty.usbmodem2101', null, false],
    [null, 'tty.usbmodem2101', false],
  ]);
});

test('usb: a failing lister reports once and keeps going', async () => {
  const errors = [];
  let calls = 0;
  const w = usb.watch({ interval: 5, list: async () => { calls += 1; throw new Error('no serialport'); }, onError: (e) => errors.push(e.message) });
  await wait(60);
  w.stop();
  assert.ok(calls > 2);
  assert.deepEqual(errors, ['no serialport']);
  assert.equal(w.current, null);
});

// ------------------------------------------------------------------ agents
test('agents: nothing installed', () => {
  const home = tmp();
  const [claude, codex] = agents.detect({ home, env: {} });
  assert.deepEqual(claude, { id: 'claude', name: 'Claude Code', installed: false, plugin: false, hooks: false });
  assert.deepEqual(codex, { id: 'codex', name: 'Codex', installed: false, plugin: false, hooks: false });
});

test('agents: sees the TM-ONE plugin in Claude Code and Codex', () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'tm-one@tm-one': true, 'other@x': true } }));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[marketplaces.tm-one]\nsource = "/x"\n\n[plugins."tm-one@tm-one"]\nenabled = true\n');
  const [claude, codex] = agents.detect({ home, env: {} });
  assert.equal(claude.installed && claude.plugin && !claude.hooks, true);
  assert.equal(codex.installed && codex.plugin && !codex.hooks, true);
});

test('agents: a disabled or absent Codex plugin is not a connection', () => {
  assert.equal(agents.codexPluginEnabled('[plugins."tm-one@tm-one"]\nenabled = false\n'), false);
  assert.equal(agents.codexPluginEnabled('[plugins."tm-one@tm-one"]\n\n[plugins."browser@openai"]\nenabled = true\n'), false);
  assert.equal(agents.codexPluginEnabled('[marketplaces.tm-one]\nsource = "/x"\n'), false);
  assert.equal(agents.claudePluginEnabled({ enabledPlugins: { 'tm-one@tm-one': false } }), false);
});

test('agents: connect then disconnect writes and removes the hooks', () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.codex'));
  const r = agents.connect('codex', { home, env: {} });
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /TM-ONE installed/);
  assert.equal(agents.detect({ home, env: {} })[1].hooks, true);
  assert.equal(agents.detect({ home, env: {} })[0].hooks, false, 'only the tool asked for');

  const u = agents.connect('codex', { uninstall: true, home, env: {} });
  assert.equal(u.ok, true, u.message);
  assert.equal(agents.detect({ home, env: {} })[1].hooks, false);
  assert.deepEqual(agents.connect('cursor'), { ok: false, message: 'Unknown tool: cursor' });
});

test('agents: counts claude and codex processes, nothing else', () => {
  const ps = [
    '/Applications/Claude.app/Contents/MacOS/Claude',
    '/Users/me/.vscode/extensions/anthropic.claude-code-2.1/resources/native-binary/claude',
    '/Users/me/.local/bin/claude',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex-code-mode-host',
    '"claude.exe',
    'node',
  ].join('\n');
  assert.deepEqual(agents.countRunning(ps), { claude: 3, codex: 1 });
});

// ------------------------------------------------------------------ hub
test('hub: parses Server-Sent Events, keeping an incomplete one for later', () => {
  const [events, rest] = hub.parseSSE('event: state\ndata: {"global":"idle"}\n\n: ping\n\nevent: sound\r\ndata: "chime"\r\n\r\nevent: state\ndata: {"glo');
  assert.deepEqual(events, [{ event: 'state', data: '{"global":"idle"}' }, { event: 'sound', data: '"chime"' }]);
  assert.equal(rest, 'event: state\ndata: {"glo');
});

test('hub: follows the local hub live, without starting another one', async () => {
  const port = 47900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js'), '--port', String(port)], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/api/state`); break; } catch { await wait(100); } }
    const states = [];
    const sounds = [];
    let started = 0;
    const stop = hub.follow({ base, start: async () => { started += 1; }, onState: (d) => states.push(d.global), onSound: (s) => sounds.push(s) });
    await wait(200);
    await fetch(`${base}/hook?agent=claude`, { method: 'POST', body: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'd1', cwd: '/tmp/x' }) });
    await wait(200);
    stop();
    assert.equal(started, 0);
    assert.deepEqual(states, ['idle', 'waiting']);
    assert.deepEqual(sounds, ['chime']);
  } finally {
    proc.kill();
  }
});

test('hub: the window changes settings and sends test signals through post()', async () => {
  const port = 47990 + Math.floor(Math.random() * 9);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-post-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'hub', 'server.js'), '--port', String(port)],
    { stdio: 'ignore', env: { ...process.env, TMONE_DATA_DIR: dataDir } });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/api/state`); break; } catch { await wait(100); } }
    assert.equal((await hub.post('/api/mode', { mode: 'bands' }, base)).mode, 'bands');
    const d = await hub.post('/state', { s: 'waiting', agent: 'test', session: 'A', cwd: '/tests/project-a' }, base);
    assert.equal(d.global, 'waiting');
    assert.equal((await hub.post('/api/rule', { cwd: '/tests/project-a', ignore: true }, base)).global, 'idle');
    assert.equal(await hub.post('/api/mode', { mode: 'nope' }, base), null);
  } finally {
    proc.kill();
  }
  assert.equal(await hub.post('/api/mode', { mode: 'bands' }, 'http://127.0.0.1:9'), null, 'no hub: null, no throw');
});

test('hub: starts the local hub when nothing answers, at most every 30 s', async () => {
  let started = 0;
  const status = [];
  const stop = hub.follow({ base: 'http://127.0.0.1:9', retry: 5, start: async () => { started += 1; }, onStatus: (up) => status.push(up) });
  await wait(150);
  stop();
  assert.equal(started, 1);
  assert.ok(status.length > 1 && status.every((up) => up === false));
});

// ------------------------------------------------------------------ icon
/** Decodes the alpha channel of one pixel from an unfiltered RGBA PNG. */
function alphaAt(buf, x, y) {
  const width = buf.readUInt32BE(16);
  let offset = 8;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') idat.push(buf.subarray(offset + 8, offset + 8 + len));
    offset += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  return raw[y * (width * 4 + 1) + 1 + x * 4 + 3];
}

test('icon: a 36 px PNG per state, filled in colour or outlined when idle', () => {
  for (const state of ['idle', 'thinking', 'waiting', 'done']) {
    const png = icon.cubePng(state);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    assert.equal(png.readUInt32BE(16), 36);
    assert.equal(png.readUInt32BE(20), 36);
    assert.equal(alphaAt(png, 0, 0), 0, 'corner is transparent');
  }
  assert.equal(alphaAt(icon.cubePng('waiting'), 18, 18), 255, 'filled');
  assert.equal(alphaAt(icon.cubePng('idle'), 18, 18), 0, 'outline only');
  assert.equal(icon.isTemplate('idle'), true);
  assert.equal(icon.isTemplate('done'), false);
});

// ------------------------------------------------------------------ link (USB serial)
test('link: the lines sent to the cube', () => {
  assert.equal(link.showLine({ bands: ['waiting'] }), 'show waiting\n');
  assert.equal(link.showLine({ bands: ['thinking', 'done', 'waiting', 'thinking', 'done'] }), 'show thinking done waiting thinking\n', 'at most 4 bands');
  assert.equal(link.showLine({ bands: ['bogus'] }), 'show idle\n');
  assert.equal(link.showLine(null), 'show idle\n');
  assert.equal(link.soundLine('chime'), 'sound chime\n');
  assert.equal(link.soundLine('ding'), 'sound ding\n');
  assert.equal(link.soundLine('boom'), null);
  assert.deepEqual(link.parseHello('tm-one 1 0.1.0\r'), { protocol: 1, version: '0.1.0' });
  assert.equal(link.parseHello('ESP-ROM:esp32s3-20210327'), null);
  assert.equal(link.devicePath('/dev/tty.usbmodem2101', 'darwin'), '/dev/cu.usbmodem2101');
  assert.equal(link.devicePath('/dev/ttyACM0', 'linux'), '/dev/ttyACM0');
});

/** A serial port that records what it receives. `firmware`: answers hello like the cube. */
function fakePort({ firmware = true } = {}) {
  const port = new EventEmitter();
  port.written = [];
  port.closed = false;
  port.write = (text, cb) => {
    port.written.push(text);
    if (firmware && text === 'hello\n') setImmediate(() => port.emit('data', Buffer.from('tm-one 1 0.1.0\r\n')));
    if (cb) setImmediate(cb);
  };
  port.close = () => { port.closed = true; };
  return port;
}

test('link: says hello, then sends the display, its changes and the sounds', async () => {
  const port = fakePort();
  const states = [];
  const l = new link.Link({ open: async (p) => { port.path = p; return port; }, onStatus: (s) => states.push(s.state), keepalive: 30 });
  l.show({ bands: ['thinking'] });
  await l.attach('/dev/tty.usbmodem2101');
  await wait(10);
  assert.equal(l.status.version, '0.1.0');
  assert.deepEqual(states, ['connecting', 'ready']);
  assert.deepEqual(port.written, ['hello\n', 'show thinking\n']);

  l.show({ bands: ['thinking'] });  // unchanged: nothing sent
  l.show({ bands: ['waiting'] });
  l.sound('chime');
  assert.deepEqual(port.written.slice(2), ['show waiting\n', 'sound chime\n']);

  await wait(80);  // keepalive
  assert.ok(port.written.filter((w) => w === 'show waiting\n').length >= 2);

  await l.close();
  assert.equal(port.written.at(-1), 'show idle\n');
  assert.equal(port.closed, true);
  assert.equal(l.status.state, 'off');
});

test('link: a board without the firmware is released for other tools', async () => {
  const port = fakePort({ firmware: false });
  const l = new link.Link({ open: async () => port, helloTimeout: 40 });
  await l.attach('/dev/cu.usbmodem1');
  await wait(80);
  assert.equal(l.status.state, 'no-firmware');
  assert.deepEqual(port.written, ['hello\n', 'hello\n']);
  assert.equal(port.closed, true);
  l.show({ bands: ['done'] });
  assert.equal(port.written.length, 2, 'nothing sent once released');
});

test('link: a busy port, then an unplugged cube', async () => {
  const busy = new link.Link({ open: async () => { throw new Error('Resource busy'); } });
  await busy.attach('/dev/cu.usbmodem1');
  assert.deepEqual(busy.status, { state: 'error', message: 'Resource busy' });

  const port = fakePort();
  const l = new link.Link({ open: async () => port });
  await l.attach('/dev/cu.usbmodem1');
  await wait(10);
  assert.equal(l.ready, true);
  port.emit('close');
  assert.equal(l.status.state, 'off');
});

test('link: the setup lights the cube on its own, then gives it back to the agents', async () => {
  const port = fakePort();
  const l = new link.Link({ open: async () => port, keepalive: 30 });
  l.show({ bands: ['thinking'] });
  l.preview(['done']);  // before the cube answers: kept until it does
  await l.attach('/dev/cu.usbmodem1');
  await wait(10);
  assert.deepEqual(port.written, ['hello\n', 'show done\n']);

  l.show({ bands: ['waiting'] });  // the agents move on: not shown over the preview
  l.preview(['done']);  // unchanged: nothing sent
  assert.equal(port.written.length, 2);
  await wait(50);  // the keepalive repeats the preview
  assert.ok(port.written.length > 2);
  assert.ok(port.written.slice(2).every((w) => w === 'show done\n'));

  l.preview(null);
  assert.equal(port.written.at(-1), 'show waiting\n');
  l.preview(['waiting']);  // same line as the display, still sent: the preview takes over again
  assert.equal(port.written.at(-1), 'show waiting\n');

  await l.close();
  assert.equal(port.written.at(-1), 'show idle\n');
  assert.equal(l.line(), 'show idle\n', 'no preview left after quitting');
});

// ------------------------------------------------------------------ setup
test('setup: the first run, then the first cube after a setup without one', () => {
  const file = path.join(tmp(), 'nested', 'setup.json');
  let p = setup.load(file);
  assert.deepEqual(p, { done: false, cube: false });
  assert.equal(setup.pending(p, false), 'all');
  assert.equal(setup.pending(p, true), 'all');

  p = setup.save(file, p, { done: true, cube: 'yes', extra: 1 });
  assert.deepEqual(p, { done: true, cube: false }, 'booleans only, known keys only');
  assert.deepEqual(setup.load(file), p, 'saved');
  assert.equal(setup.pending(p, false), null, 'no cube: nothing to ask');
  assert.equal(setup.pending(p, true), 'cube', 'a cube answers for the first time');

  p = setup.save(file, p, { cube: true });
  assert.equal(setup.pending(p, true), null);
  assert.deepEqual(setup.load(file), { done: true, cube: true });
});

test('setup: a damaged or unwritable file never gets in the way', () => {
  const dir = tmp();
  const file = path.join(dir, 'setup.json');
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(setup.load(file), { done: false, cube: false });
  fs.writeFileSync(file, 'null');
  assert.deepEqual(setup.load(file), { done: false, cube: false });

  const blocked = path.join(dir, 'a-file', 'setup.json');  // its folder is a file
  fs.writeFileSync(path.join(dir, 'a-file'), '');
  assert.deepEqual(setup.save(blocked, { done: false, cube: false }, { done: true }), { done: true, cube: false }, 'kept for this run');
});

// ------------------------------------------------------------------ core (packaged app)
test('core: hooks, hub and src next to desktop/, or in the packaged app\'s resources', () => {
  const repo = path.join(__dirname, '..');
  assert.equal(core.coreRoot(undefined), repo, 'outside Electron');
  assert.equal(core.coreRoot(tmp()), repo, 'Electron in development: its resources hold no copy');
  const resources = tmp();
  fs.mkdirSync(path.join(resources, 'core', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(resources, 'core', 'hooks', 'installer.js'), '');
  assert.equal(core.coreRoot(resources), path.join(resources, 'core'));
  assert.equal(core.load('hooks/installer'), require('../hooks/installer'));
});

test('core: the packaged app carries everything the installer copies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'package.json'), 'utf8'));
  const packed = pkg.build.extraResources.flatMap((r) => (r.filter
    ? r.filter.map((f) => path.posix.join(r.to.replace(/^core\/?/, ''), f))
    : [r.to.replace(/^core\//, '')]));
  for (const f of require('../hooks/installer').APP_FILES) assert.ok(packed.includes(f), f);
});

