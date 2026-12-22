'use strict';
// The desktop app's logic, without Electron or serialport: both are only loaded by the app itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const http = require('node:http');

const usb = require('../desktop/lib/usb');
const agents = require('../desktop/lib/agents');
const hub = require('../desktop/lib/hub');
const icon = require('../desktop/lib/icon');
const menu = require('../desktop/lib/menu');
const link = require('../desktop/lib/link');
const bluetooth = require('../desktop/lib/bluetooth');
const setup = require('../desktop/lib/setup');
const journal = require('../desktop/lib/log');
const core = require('../desktop/lib/core');
const view = require('../desktop/lib/view');
const { focus, plan, locate } = require('../desktop/lib/focus');
const { Fleet, Absence, loadRegistry } = require('../desktop/lib/cubes');
const { EventEmitter } = require('node:events');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-desktop-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ usb
test('usb: finds the Espressif boards, whatever the vendor id spelling', () => {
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
  assert.deepEqual(usb.findCubes([...ports, { path: '/dev/tty.usbmodem3101', vendorId: '303a' }]).map((p) => p.path),
    ['/dev/tty.usbmodem2101', '/dev/tty.usbmodem3101'], 'every one of them, for several cubes');
});

test('usb: the boards named TM-ONE come before any other ESP32', () => {
  const boards = usb.findCubes([
    { path: '/dev/tty.usbmodem1', vendorId: '303a', manufacturer: 'Espressif' },
    { path: '/dev/tty.usbmodem2', vendorId: '303a', manufacturer: 'TM-ONE', serialNumber: 'F4:12:FA:00:00:01' },
  ]);
  assert.deepEqual(boards.map((b) => b.path), ['/dev/tty.usbmodem2', '/dev/tty.usbmodem1']);
  assert.deepEqual(usb.describe(boards[0]), { path: '/dev/tty.usbmodem2', name: 'tty.usbmodem2', named: true, vendorId: '303a', productId: '0000', serial: 'F4:12:FA:00:00:01' });
});

test('usb: reports the first check, then each board plugged in and unplugged', async () => {
  const one = { path: '/dev/tty.usbmodem2101', vendorId: '303a' };
  const two = { path: '/dev/tty.usbmodem3101', vendorId: '303a' };
  const sequence = [[], [], [one], [one], [one, two], [two], []];
  let i = 0;
  const events = [];
  const w = usb.watch({
    interval: 5,
    list: async () => sequence[Math.min(i++, sequence.length - 1)],
    onChange: (boards, before, initial) => events.push([boards.map((b) => b.name), before.map((b) => b.name), initial]),
  });
  await wait(120);
  w.stop();
  assert.deepEqual(events, [
    [[], [], true],
    [['tty.usbmodem2101'], [], false],
    [['tty.usbmodem2101', 'tty.usbmodem3101'], ['tty.usbmodem2101'], false],
    [['tty.usbmodem3101'], ['tty.usbmodem2101', 'tty.usbmodem3101'], false],
    [[], ['tty.usbmodem3101'], false],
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
  assert.deepEqual(w.current, []);
});

// ------------------------------------------------------------------ agents
test('agents: nothing installed', () => {
  const home = tmp();
  const [claude, codex] = agents.detect({ home, env: {} });
  assert.deepEqual(claude, { id: 'claude', name: 'Claude Code', installed: false, hooks: false });
  assert.deepEqual(codex, { id: 'codex', name: 'Codex', installed: false, hooks: false });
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

/** A stand-in for the packaged TM-ONE.app: the installer only checks that its binary is there. */
function fakeBundle() {
  const bundle = path.join(tmp(), 'TM-ONE.app');
  fs.mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Contents', 'MacOS', 'TM-ONE'), '');
  return bundle;
}

test('agents: at launch, the packaged app brings the connected tools up to date, and only them', () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.codex'));
  const bundle = fakeBundle();
  assert.equal(agents.refresh(bundle, { home, env: {} }), null, 'nothing connected: nothing written');
  assert.equal(fs.existsSync(path.join(home, '.tm-one')), false);

  agents.connect('codex', { home, env: {} });  // connected with node, from a terminal
  const relay = path.join(home, '.tm-one', 'app', 'hooks', 'relay.js');
  fs.writeFileSync(relay, '// an older version');
  const r = agents.refresh(bundle, { home, env: {} });
  assert.equal(r.ok, true, r.message);
  assert.doesNotMatch(fs.readFileSync(relay, 'utf8'), /older version/, 'this version\'s relay');
  const hooks = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8'));
  assert.match(hooks.hooks.Stop[0].hooks[0].command, /tm-one-node" ".*relay\.js" --agent codex$/, 'now run by the app\'s Node.js');
  assert.equal(fs.existsSync(path.join(home, '.claude', 'settings.json')), false, 'Claude Code was not connected: left alone');
  assert.match(agents.refresh(bundle, { home, env: {} }).message, /unchanged/, 'the next launch changes nothing');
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

// ------------------------------------------------------------------ hub (run by the app)
test('hub: the app runs it, and hears every change and sound', async () => {
  const states = [];
  const sounds = [];
  const status = [];
  const port = 48000 + Math.floor(Math.random() * 400);
  const h = hub.run({ port, dataDir: tmp(), onState: (d) => states.push(d.global), onSound: (s) => sounds.push(s), onStatus: (up) => status.push(up) });
  try {
    await wait(50);
    assert.deepEqual(status, [true]);
    assert.equal(h.up, true);
    await fetch(`http://127.0.0.1:${port}/hook?agent=claude`, { method: 'POST', body: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'd1', cwd: '/tmp/x' }) });
    assert.deepEqual(states, ['waiting']);
    assert.deepEqual(sounds, ['chime']);
    assert.equal(h.apply('mode', { mode: 'bands' }).mode, 'bands', 'the window\'s settings');
    assert.equal(h.apply('mode', { mode: 'nope' }), null);
  } finally {
    await h.stop();
  }
});

test('hub: a port already taken is tried again until it frees up', async () => {
  const blocker = http.createServer();
  const port = await new Promise((r) => blocker.listen(0, '127.0.0.1', () => r(blocker.address().port)));
  const status = [];
  const h = hub.run({ port, dataDir: tmp(), retry: 20, onStatus: (up, message) => status.push([up, message]) });
  try {
    await wait(60);
    assert.equal(h.up, false);
    assert.match(status[0][1], new RegExp(`Port ${port} is used by another program`));
    assert.ok(h.display().bands, 'the display still works meanwhile');
    await new Promise((r) => blocker.close(r));
    await wait(80);
    assert.equal(h.up, true);
    assert.deepEqual(status.at(-1), [true, null]);
  } finally {
    await h.stop();
  }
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

test('icon: the menu bar shows three pills, in colour or black (template) when idle', () => {
  for (const state of ['idle', 'thinking', 'waiting', 'done', 'error']) {
    const png = icon.barsPng(state);
    assert.equal(png.readUInt32BE(16), 36);
    assert.equal(png.readUInt32BE(20), 36);
    assert.equal(alphaAt(png, 0, 0), 0, 'corner is transparent');
    assert.equal(alphaAt(png, 18, 18), 255, 'middle pill');
    assert.equal(alphaAt(png, 8, 18), 255, 'left pill');
    assert.equal(alphaAt(png, 27, 18), 255, 'right pill');
    assert.equal(alphaAt(png, 12, 18), 0, 'gap between pills');
    assert.equal(alphaAt(png, 18, 2), 0, 'space above');
  }
  const small = icon.barsPng('done', 32);
  assert.equal(small.readUInt32BE(16), 32);
  assert.equal(alphaAt(small, 16, 16), 255, 'a session in the menu: same pills, 16 pt');
  const outline = icon.barsPng('idle', 36, { outline: true });
  assert.equal(alphaAt(outline, 18, 18), 0, 'no cube: the middle pill is hollow');
  assert.equal(alphaAt(outline, 18, 5), 255, 'its edge drawn');
  assert.equal(alphaAt(outline, 0, 0), 0, 'corner still transparent');
  assert.equal(icon.isTemplate('idle'), true);
  assert.equal(icon.isTemplate('done'), false);
});

test('icon: a 32 px status dot, round and centred', () => {
  const png = icon.dotPng('ok');
  assert.equal(png.readUInt32BE(16), 32);
  assert.equal(alphaAt(png, 16, 16), 255, 'filled in the middle');
  assert.equal(alphaAt(png, 2, 16), 0, 'transparent on the side');
  assert.equal(alphaAt(png, 4, 4), 0, 'round, not square');
});

// ------------------------------------------------------------------ menu bar menu
const MAC = { headers: true, sublabels: true, symbols: true };
const BOARD1 = { path: '/dev/tty.usbmodem1', name: 'usbmodem1' };
/** A cube as lib/cubes.js describes it: Desk, over USB, unless `patch` says otherwise. */
const cubeOf = (patch = {}) => ({
  id: 'desk', name: 'Desk', finish: 'graphite', sound: false, named: true, paired: true,
  board: BOARD1, via: 'usb', link: { state: 'ready', version: '0.1.0' }, wireless: 'paired',
  offer: null, flash: null, bluetooth: { state: 'off' }, usbError: null, ...patch,
});
const menuStatus = (patch = {}) => ({
  cubes: [cubeOf()],
  boards: [],
  hub: true,
  hubError: null,
  display: { global: 'idle', cubes: [{ id: 'desk', mode: 'priority', global: 'idle', bands: ['idle'] }], sessions: [] },
  tools: [{ id: 'claude', hooks: true }],
  setup: { done: true, cube: true, pending: null },
  login: { packaged: true, on: true },
  update: null,
  ...patch,
});
const labels = (items) => items.map((i) => (i.type === 'separator' ? '—' : i.label));
const find = (items, label) => items.find((i) => i.label === label);

test('menu: the cubes, the sessions, then the window, with Quit on its own; the settings are in the window', () => {
  const items = menu.template(menuStatus(), MAC);
  assert.deepEqual(labels(items), ['TM-ONE', 'Desk', '—', 'Sessions', 'No sessions yet', '—', 'Open TM-ONE', 'Settings…', '—', 'Quit TM-ONE']);
  assert.equal(items[0].type, 'header');
  assert.deepEqual(find(items, 'Desk'), { label: 'Desk', sublabel: 'Idle · USB', icon: 'state:idle', action: 'open' }, 'its light, and how it is reached');
  assert.equal(find(items, 'No sessions yet').enabled, false);
  assert.equal(find(items, 'Quit TM-ONE').role, 'quit');
  assert.ok(items.every((i) => !i.submenu));
  const settings = find(items, 'Settings…');
  assert.equal(settings.action, 'settings');
  assert.equal(settings.accelerator, 'CommandOrControl+,');
});

test('menu: each cube with its light, the sessions on a cube in the hub\'s order, and the others counted', () => {
  const sessions = [
    { key: 'claude:3', agent: 'claude', project: 'secret', state: 'waiting', tracked: false, cube: '' },
    { key: 'claude:4', agent: 'claude', project: 'tm-one', state: 'waiting', tracked: true, cube: 'desk', cwd: '/code/tm-one' },
    { key: 'codex:2', agent: 'codex', project: 'api', state: 'thinking', tracked: true, cube: 'studio' },
    { key: 'claude:5', agent: 'claude', project: 'site', state: 'thinking', tracked: true, cube: '' },
    { key: 'claude:1', agent: 'claude', project: 'docs', state: 'idle', tracked: true, cube: 'desk' },
  ];
  const cubes = [cubeOf(), cubeOf({ id: 'studio', name: 'Studio', board: null, via: 'bluetooth' })];
  const lit = [{ id: 'desk', global: 'waiting', bands: ['waiting'] }, { id: 'studio', global: 'thinking', bands: ['thinking'] }];
  const items = menu.template(menuStatus({ cubes, display: { global: 'waiting', cubes: lit, sessions } }), MAC);
  assert.deepEqual(find(items, 'Studio'), { label: 'Studio', sublabel: 'Thinking · Bluetooth', icon: 'state:thinking', action: 'open' });
  const rows = items.filter((i) => i.action === 'jump');
  assert.deepEqual(rows.map((r) => r.label), ['tm-one', 'api', 'docs'], 'the sessions on no cube are left out');
  assert.deepEqual(rows[0], { label: 'tm-one', sublabel: 'Waiting · Claude Code · Desk', icon: 'state:waiting', action: 'jump', target: 'claude:4', toolTip: '/code/tm-one' });
  assert.equal(rows[1].sublabel, 'Thinking · Codex · Studio');
  assert.deepEqual(find(items, '2 with no cube…'), { label: '2 with no cube…', action: 'sessions', icon: undefined });
  const failed = menu.template(menuStatus({ display: { global: 'error', cubes: [], sessions: [{ key: 'claude:9', agent: 'claude', project: 'api', state: 'error', error: 'rate_limit', tracked: true, cube: 'desk' }] } }), MAC);
  assert.equal(find(failed, 'api').sublabel, 'Error · Claude Code · Usage limit reached · Desk', 'why, in a few words');
  assert.equal(find(failed, 'api').icon, 'state:error');

  const many = Array.from({ length: menu.MAX_SESSIONS + 2 }, (_, n) => ({ key: `claude:${n}`, agent: 'claude', project: `p${n}`, state: 'thinking', tracked: true, cube: 'desk' }));
  const long = menu.template(menuStatus({ display: { global: 'thinking', cubes: [], sessions: many } }), MAC);
  assert.equal(long.filter((i) => i.action === 'jump').length, menu.MAX_SESSIONS);
  assert.deepEqual(find(long, '2 more on the cubes…'), { label: '2 more on the cubes…', action: 'sessions', icon: undefined });
  const loose = menu.template(menuStatus({ display: { global: 'thinking', cubes: [], sessions: [{ ...many[0], cube: '' }] } }), MAC);
  assert.deepEqual(labels(loose).slice(4, 6), ['None on a cube', '1 with no cube…'], 'nothing lights a cube until a session is put on it');
});

test('menu: what to do when the cubes, the hub or the agents are not there yet', () => {
  const none = menu.template(menuStatus({ cubes: [], tools: [] }), MAC);
  assert.deepEqual(find(none, 'No cube yet'), { label: 'No cube yet', sublabel: 'Plug one in over USB to add it', icon: 'dot:off', action: 'open' });
  assert.equal(find(none, 'Connect Claude Code or Codex…').action, 'open');

  const old = menu.template(menuStatus({ cubes: [cubeOf({ link: { state: 'incompatible', version: '0.0.9', update: 'firmware' } })] }), MAC);
  assert.deepEqual(find(old, 'Desk'), { label: 'Desk', sublabel: 'Firmware too old', icon: 'dot:warn', action: 'open' });
  assert.deepEqual(find(old, 'Connect to Desk again'), { label: 'Connect to Desk again', icon: 'symbol:arrow.clockwise', action: 'retry', target: 'desk' });
  const bare = menu.template(menuStatus({ cubes: [], boards: [{ key: 'usb:/dev/tty.usbmodem1', board: BOARD1, via: 'usb', link: { state: 'no-firmware' }, offer: { action: 'install', to: '0.6.0', usb: true } }] }), MAC);
  assert.equal(find(bare, 'No TM-ONE firmware').sublabel, 'usbmodem1');
  assert.deepEqual(find(bare, 'Install TM-ONE on the Board…'), { label: 'Install TM-ONE on the Board…', sublabel: 'Firmware 0.6.0', icon: 'symbol:arrow.down.circle', action: 'flash', target: 'usb:/dev/tty.usbmodem1' });
  assert.equal(find(menu.template(menuStatus({ cubes: [], usbError: 'no serialport' }), MAC), 'USB detection unavailable').icon, 'dot:warn');

  const down = menu.template(menuStatus({ hub: false, hubError: 'port 4747 is taken' }), MAC);
  assert.deepEqual(find(down, 'Not receiving events'), { label: 'Not receiving events', sublabel: 'port 4747 is taken', icon: 'dot:warn', action: 'open' });
  assert.equal(find(menu.template(menuStatus({ hub: false }), MAC), 'Starting…').enabled, false);
});

test('menu: a new release, right above the window', () => {
  const items = menu.template(menuStatus({ update: { version: '0.3.0' } }), MAC);
  assert.deepEqual(labels(items).slice(6, 8), ['Download TM-ONE 0.3.0…', 'Open TM-ONE']);
  assert.equal(find(items, 'Download TM-ONE 0.3.0…').action, 'update');
});

test('menu: one line per item, no headers and no SF Symbols where the menu can\'t show them', () => {
  const items = menu.template(menuStatus({ display: { global: 'done', cubes: [{ id: 'desk', global: 'done', bands: ['done'] }], sessions: [{ key: 'claude:1', agent: 'claude', project: 'tm-one', state: 'done', tracked: true, cube: 'desk' }] } }), {});
  assert.deepEqual(items[0], { label: 'TM-ONE', enabled: false });
  assert.equal(find(items, 'Desk · Done · USB').icon, 'state:done');
  assert.equal(find(items, 'tm-one · Done · Claude Code · Desk').icon, 'state:done');
  assert.equal(find(items, 'Open TM-ONE').icon, undefined);
  assert.ok(items.every((i) => !('sublabel' in i)));
});

test('menu: a cube over Bluetooth, or looked for once paired', () => {
  const old = menu.template(menuStatus({ cubes: [cubeOf({ board: null, via: 'bluetooth', link: { state: 'incompatible', version: '0.0.9', update: 'firmware' } })] }), MAC);
  assert.equal(find(old, 'Connect to Desk again').action, 'retry');
  const away = (bluetooth, more = {}) => menu.template(menuStatus({ cubes: [cubeOf({ board: null, via: null, link: { state: 'off' }, bluetooth, ...more })] }), MAC);
  assert.deepEqual(find(away({ state: 'searching' }), 'Desk'), { label: 'Desk', sublabel: 'Looking for the cube…', icon: 'dot:search', action: 'open' });
  assert.deepEqual(find(away({ state: 'powered-off' }), 'Desk'), { label: 'Desk', sublabel: 'Bluetooth is off', icon: 'dot:warn', action: 'open' });
  const denied = away({ state: 'unauthorized' });
  assert.equal(find(denied, 'Desk').sublabel, 'Bluetooth not allowed');
  assert.equal(find(denied, 'Connect to Desk again').action, 'retry', 'once allowed');
  assert.equal(find(away({ state: 'off' }, { paired: false }), 'Desk').sublabel, 'Not plugged in', 'never paired: only USB');
});

test('menu: a newer firmware to write, a bare board to install, and the update being written', () => {
  const update = menu.template(menuStatus({ cubes: [cubeOf({ offer: { action: 'update', from: '0.4.0', to: '0.5.0', usb: true } })] }), MAC);
  assert.deepEqual(labels(update).slice(1, 3), ['Desk', 'Update Desk to 0.5.0…']);
  assert.deepEqual(find(update, 'Update Desk to 0.5.0…'), { label: 'Update Desk to 0.5.0…', sublabel: 'Firmware 0.4.0 now', icon: 'symbol:arrow.down.circle', action: 'flash', target: 'desk' });
  const away = menu.template(menuStatus({ cubes: [cubeOf({ board: null, via: 'bluetooth', offer: { action: 'update', from: '0.4.0', to: '0.5.0', usb: false } })] }), MAC);
  assert.equal(find(away, 'Firmware 0.5.0 available for Desk').sublabel, 'Plug it in to update it');
  const busy = menu.template(menuStatus({ cubes: [cubeOf({ link: { state: 'off' }, flash: { state: 'flashing', to: '0.5.0', progress: 0.416 } })] }), MAC);
  assert.deepEqual(find(busy, 'Updating Desk to 0.5.0…'), { label: 'Updating Desk to 0.5.0…', sublabel: '▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱  42 % · keep it plugged in', icon: 'symbol:arrow.down.circle', enabled: false });
  assert.equal(menu.bar(0), '▱'.repeat(16));
  assert.equal(menu.bar(1), '▰'.repeat(16));
  assert.equal(menu.bar(2, 4), '▰▰▰▰', 'never past full');
  assert.equal(menu.bar(undefined, 4), '▱▱▱▱');
  assert.equal(labels(menu.template(menuStatus(), MAC)).some((l) => /Update|Install/.test(l)), false, 'up to date: nothing');
});

test('menu and window: one firmware at a time, the others wait', () => {
  const offer = { action: 'update', from: '0.4.0', to: '0.5.0', usb: true };
  const studio = cubeOf({ id: 'studio', name: 'Studio', offer });
  const status = menuStatus({ cubes: [cubeOf({ link: { state: 'off' }, flash: { state: 'flashing', to: '0.5.0', progress: 0.4 } }), studio] });
  const waiting = find(menu.template(status, MAC), 'Update Studio to 0.5.0…');
  assert.deepEqual([waiting.enabled, waiting.sublabel], [false, 'After the update in progress']);
  assert.equal(view.writing(status), status.cubes[0]);
  assert.equal(view.connection(studio, { busy: true }).wait, true);
  assert.equal(view.connection(studio).wait, undefined);
});

// ------------------------------------------------------------------ link (USB serial)
test('link: the lines sent to the cube', () => {
  assert.equal(link.showLine({ bands: ['waiting'] }), 'show waiting\n');
  assert.equal(link.showLine({ bands: ['thinking', 'done', 'waiting', 'thinking', 'done'] }), 'show thinking done waiting thinking\n', 'at most 4 bands');
  assert.equal(link.showLine({ bands: ['bogus'] }), 'show idle\n');
  assert.equal(link.showLine(null), 'show idle\n');
  assert.equal(link.ledLine({ bands: ['done', 'thinking'], global: 'thinking' }), 'led thinking\n', 'the state the hub picked, not a band');
  assert.equal(link.ledLine({ bands: ['done'], global: 'bogus' }), 'led idle\n');
  assert.equal(link.ledLine(null), 'led idle\n');
  assert.equal(link.displayLines({ bands: ['done', 'waiting'], global: 'waiting' }), 'show done waiting\nled waiting\n');
  assert.equal(link.soundLine('chime'), 'sound chime\n');
  assert.equal(link.soundLine('ding'), 'sound ding\n');
  assert.equal(link.soundLine('boom'), null);
  assert.deepEqual(link.parseHello('tm-one 1 0.1.0\r'), { protocol: 1, version: '0.1.0' });
  assert.equal(link.parseHello('ESP-ROM:esp32s3-20210327'), null);
  assert.equal(link.devicePath('/dev/tty.usbmodem2101', 'darwin'), '/dev/cu.usbmodem2101');
  assert.equal(link.devicePath('/dev/ttyACM0', 'linux'), '/dev/ttyACM0');
});

/**
 * A serial port that records what it receives. `firmware`: answers hello like the cube, with `hello`.
 * `pairs`: answers pair like a firmware with Bluetooth (0.4.0 and later). `id`: answers id (0.6.0).
 */
function fakePort({ firmware = true, hello = 'tm-one 1 0.1.0', pairs = true, id = null } = {}) {
  const port = new EventEmitter();
  port.written = [];
  port.closed = false;
  port.write = (text, cb) => {
    port.written.push(text);
    if (firmware && text === 'hello\n') setImmediate(() => port.emit('data', Buffer.from(`${hello}\r\n`)));
    if (firmware && id && text === 'id\n') setImmediate(() => port.emit('data', Buffer.from(`id ${id}\r\n`)));
    if (firmware && pairs && /^pair [0-9a-f]{32}\n$/.test(text)) setImmediate(() => port.emit('data', Buffer.from('paired\r\n')));
    if (cb) setImmediate(cb);
  };
  port.close = () => { port.closed = true; };
  return port;
}

test('link: says hello, then sends the display, its changes and the sounds', async () => {
  const port = fakePort();
  const states = [];
  const l = new link.Link({ open: async (p) => { port.path = p; return port; }, onStatus: (s) => states.push(s.state), keepalive: 30 });
  l.show({ bands: ['done', 'thinking'], global: 'thinking' });
  await l.attach('/dev/tty.usbmodem2101');
  await wait(10);
  assert.equal(l.status.version, '0.1.0');
  assert.deepEqual(states, ['connecting', 'ready']);
  assert.deepEqual(port.written, ['hello\n', 'show done thinking\nled thinking\n']);

  l.show({ bands: ['done', 'thinking'], global: 'thinking' });  // unchanged: nothing sent
  l.show({ bands: ['done', 'waiting'], global: 'waiting' });
  l.sound('chime');
  assert.deepEqual(port.written.slice(2), ['show done waiting\nled waiting\n', 'sound chime\n']);

  await wait(80);  // keepalive
  assert.ok(port.written.filter((w) => w === 'show done waiting\nled waiting\n').length >= 2);

  await l.close();
  assert.equal(port.written.at(-1), 'show idle\nled idle\nbye\n', 'idle for older firmware, then bye');
  assert.equal(port.closed, true);
  assert.equal(l.status.state, 'off');
});

test('link: error only to a firmware that shows it, waiting in its place for the others', async () => {
  const d = { bands: ['thinking', 'error'], global: 'error' };
  assert.equal(link.displayLines(d, '0.5.0'), 'show thinking error\nled error\n');
  assert.equal(link.displayLines(d, '0.4.3'), 'show thinking waiting\nled waiting\n', 'it would ignore the whole line');
  assert.equal(link.displayLines(d), 'show thinking waiting\nled waiting\n', 'a version not known yet');
  for (const [hello, line] of [['tm-one 1 0.4.3', 'show waiting\nled waiting\n'], ['tm-one 1 0.5.0', 'show error\nled error\n']]) {
    const port = fakePort({ hello });
    const l = new link.Link({ open: async () => port, keepalive: 1000 });
    l.show({ bands: ['error'], global: 'error' });
    await l.attach('/dev/tty.usbmodem1');
    await wait(10);
    assert.equal(port.written[1], line, hello);
    l.preview('thinking');
    l.preview('error');
    assert.equal(port.written.at(-1), line, 'the window\'s test light too');
    await l.close();
  }
});

test('link: logs a late keepalive and what the cube says out of turn', async () => {
  const port = fakePort();
  const lines = [];
  const l = new link.Link({ open: async () => port, log: (line) => lines.push(line), keepalive: 20 });
  await l.attach('/dev/tty.usbmodem2101');
  await wait(10);
  port.emit('data', Buffer.from('ESP-ROM:esp32s3-20210327\r\nrst:0xc (RTC_SW_CPU_RST)\r\n\r\ntm-one 1 0.1.0\r\n'));
  assert.deepEqual(lines, ['cube said: ESP-ROM:esp32s3-20210327', 'cube said: rst:0xc (RTC_SW_CPU_RST)'], 'not blank lines, nor a second hello');

  const block = Date.now() + 80;  // the app's event loop held up, as App Nap or a busy main thread would
  while (Date.now() < block) { /* busy */ }
  await wait(30);
  assert.match(lines.at(-1), /^cube keepalive late: \d+ s since the last one$/);
  await l.close();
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

test('link: a firmware speaking another protocol is released, saying which side to update', async () => {
  for (const [protocol, update] of [[link.PROTOCOL + 1, 'app'], [link.PROTOCOL - 1, 'firmware']]) {
    const port = fakePort({ hello: `tm-one ${protocol} 9.9.9` });
    const l = new link.Link({ open: async () => port, helloTimeout: 40 });
    l.show({ bands: ['done'], global: 'done' });
    await l.attach('/dev/cu.usbmodem1');
    await wait(80);  // past the hello timeout: still incompatible, not no-firmware
    assert.equal(l.status.state, 'incompatible');
    assert.equal(l.status.version, '9.9.9');
    assert.equal(l.status.protocol, protocol);
    assert.equal(l.status.update, update);
    assert.deepEqual(port.written, ['hello\n'], 'nothing shown, no second hello');
    assert.equal(port.closed, true, 'the board is free to be flashed');
  }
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
  l.show({ bands: ['thinking'], global: 'thinking' });
  l.preview('done');  // before the cube answers: kept until it does
  await l.attach('/dev/cu.usbmodem1');
  await wait(10);
  assert.deepEqual(port.written, ['hello\n', 'show done\nled done\n']);

  l.show({ bands: ['waiting'], global: 'waiting' });  // the agents move on: not shown over the preview
  l.preview('done');  // unchanged: nothing sent
  assert.equal(port.written.length, 2);
  await wait(50);  // the keepalive repeats the preview
  assert.ok(port.written.length > 2);
  assert.ok(port.written.slice(2).every((w) => w === 'show done\nled done\n'));

  l.preview(null);
  assert.equal(port.written.at(-1), 'show waiting\nled waiting\n');
  l.preview('waiting');  // same lines as the display, still sent: the preview takes over again
  assert.equal(port.written.at(-1), 'show waiting\nled waiting\n');

  await l.close();
  assert.equal(port.written.at(-1), 'show idle\nled idle\nbye\n', 'idle for older firmware, then bye');
  assert.equal(l.line(), 'show idle\nled idle\n', 'no preview left after quitting');
});

test('link: spins while a session is dragged, over the display, on firmware that knows how', async () => {
  const port = fakePort({ hello: 'tm-one 1 0.7.0', id: 'f412fa001122' });
  const l = new link.Link({ open: async () => port, keepalive: 30 });
  l.show({ bands: ['thinking'], global: 'thinking' });
  await l.attach('/dev/cu.usbmodem1');
  await wait(10);
  l.spin('slow');
  l.spin('fast');
  assert.deepEqual(port.written.slice(-2), ['spin slow\n', 'spin fast\n']);
  const sent = port.written.length;
  l.show({ bands: ['waiting'], global: 'waiting' });  // not shown over the spin
  assert.equal(port.written.length, sent);
  await wait(50);  // the keepalive repeats it
  assert.ok(port.written.length > sent);
  assert.ok(port.written.slice(sent).every((w) => w === 'spin fast\n'));
  l.spin(null);
  assert.equal(port.written.at(-1), 'show waiting\nled waiting\n');
  await l.close();

  const old = fakePort({ hello: 'tm-one 1 0.6.0', id: 'f412fa001122' });
  const o = new link.Link({ open: async () => old });
  await o.attach('/dev/cu.usbmodem1');
  await wait(10);
  const before = old.written.length;
  o.spin('slow');
  assert.equal(old.written.length, before, 'older firmware keeps its display');
  await o.close();
});

test('link: pairs the cube over USB, and tells a firmware without Bluetooth', async () => {
  const secret = '0f'.repeat(16);
  const port = fakePort();
  const l = new link.Link({ open: async () => port });
  assert.equal(await l.pair(secret), false, 'not before the cube answers');
  await l.attach('/dev/cu.usbmodem1');
  await wait(10);
  assert.equal(await l.pair(secret), true);
  assert.equal(port.written.at(-1), `pair ${secret}\n`);
  assert.equal(await l.pair('not hex'), false, 'only a 16-byte secret in hex');
  l.detach();

  const older = fakePort({ pairs: false });  // firmware before 0.4.0: ignores the line
  const o = new link.Link({ open: async () => older, pairTimeout: 30 });
  await o.attach('/dev/cu.usbmodem1');
  await wait(10);
  assert.equal(await o.pair(secret), false);
  o.detach();

  const unplugged = fakePort({ pairs: false });
  const u = new link.Link({ open: async () => unplugged, pairTimeout: 1000 });
  await u.attach('/dev/cu.usbmodem1');
  await wait(10);
  const asked = u.pair(secret);
  u.detach();
  assert.equal(await asked, false, 'unplugged while waiting: answered at once');
});

test('link: asks firmware 0.6.0 or later which cube it is, before it is ready', async () => {
  const port = fakePort({ hello: 'tm-one 1 0.6.0', id: 'f412fa001122' });
  const states = [];
  const l = new link.Link({ open: async () => port, onStatus: (s) => states.push(s), keepalive: 1000 });
  await l.attach('/dev/tty.usbmodem1');
  await wait(20);
  assert.deepEqual(states.map((x) => x.state), ['connecting', 'ready']);
  assert.equal(l.status.id, 'f412fa001122');
  assert.deepEqual(port.written.slice(0, 3), ['hello\n', 'id\n', 'show idle\nled idle\n'], 'the display once it said');
  await l.close();

  const silent = fakePort({ hello: 'tm-one 1 0.6.0' });
  const quiet = new link.Link({ open: async () => silent, idTimeout: 20, keepalive: 1000 });
  await quiet.attach('/dev/tty.usbmodem2');
  await wait(5);
  assert.equal(quiet.status.state, 'connecting', 'waits for its id');
  await wait(40);
  assert.equal(quiet.status.state, 'ready', 'ready without one, after a while');
  assert.equal('id' in quiet.status, false);
  await quiet.close();

  const old = fakePort({ hello: 'tm-one 1 0.5.1', id: 'f412fa001122' });
  const before = new link.Link({ open: async () => old, keepalive: 1000 });
  await before.attach('/dev/tty.usbmodem3');
  await wait(20);
  assert.equal(old.written.includes('id\n'), false, 'older firmware isn\'t asked');
  assert.equal(before.status.state, 'ready');
  await before.close();
  assert.equal(link.parseId('id f412fa001122\r'), 'f412fa001122');
  assert.equal(link.parseId('id F412'), null);
});

test('link: speaks over another connection when given one (Bluetooth)', async () => {
  const port = fakePort();
  const opened = [];
  const l = new link.Link({ open: async (p) => { opened.push(p); return fakePort(); } });
  l.show({ bands: ['thinking'], global: 'thinking' });
  await l.attach('bluetooth:cube-1', async (p) => { opened.push(`given ${p}`); return port; });
  await wait(10);
  assert.deepEqual(opened, ['given bluetooth:cube-1'], 'the serial port is left alone');
  assert.equal(l.ready, true);
  assert.deepEqual(port.written, ['hello\n', 'show thinking\nled thinking\n']);
  l.detach();
});

// ------------------------------------------------------------------ bluetooth
test('bluetooth: the pairing secret, its proof and the pieces written', () => {
  assert.match(bluetooth.newSecret(), /^[0-9a-f]{32}$/);
  assert.notEqual(bluetooth.newSecret(), bluetooth.newSecret());
  // HMAC-SHA256(secret, nonce as written): what the firmware computes too.
  assert.equal(bluetooth.proof('000102030405060708090a0b0c0d0e0f', '00112233445566778899aabbccddeeff'),
    '30fe153958c2c4d60a4aade50b5c67a2449dcfa28fcc121a1f6123ed3aa83e8f');
  assert.deepEqual(bluetooth.pieces('show thinking done waiting thinking\n').map(String), ['show thinking done w', 'aiting thinking\n']);
  assert.deepEqual(bluetooth.pieces(''), []);
  assert.ok(bluetooth.PIECE <= 20, 'fits the smallest BLE packet');
  assert.equal(bluetooth.isCube({ advertisement: { serviceUuids: [bluetooth.UUIDS.service.toUpperCase()] } }), true);
  assert.equal(bluetooth.isCube({ advertisement: { serviceUuids: ['180d'] } }), false);
  assert.equal(bluetooth.isCube({}), false);
});

test('bluetooth: the app and the firmware use the same service', () => {
  const ino = fs.readFileSync(path.join(__dirname, '..', 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  for (const [name, uuid] of [['SERVICE_UUID', bluetooth.UUIDS.service], ['RX_UUID', bluetooth.UUIDS.rx], ['TX_UUID', bluetooth.UUIDS.tx]]) {
    assert.match(ino, new RegExp(`${name}\\("${uuid}"\\)`), name);
  }
});

test('bluetooth: the pairing is kept in a file only this user reads, and a damaged one is ignored', () => {
  const file = path.join(tmp(), 'nested', 'cube.json');
  assert.deepEqual(bluetooth.loadPairing(file), { secret: null, paired: false });
  const secret = 'ab'.repeat(16);
  assert.deepEqual(bluetooth.savePairing(file, { secret, paired: true, extra: 1 }), { secret, paired: true });
  assert.deepEqual(bluetooth.loadPairing(file), { secret, paired: true });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, JSON.stringify({ secret: 'short', paired: true }));
  assert.deepEqual(bluetooth.loadPairing(file), { secret: null, paired: false });
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(bluetooth.loadPairing(file), { secret: null, paired: false });
});

/**
 * A cube in reach, as noble shows it: it answers like the firmware (nonce, auth, hello), records
 * the lines it gets and the size of each write. `secret`: the one it was paired with, or null.
 */
function fakeCube({ id = 'cube-1', secret = 'ab'.repeat(16), nonce = '0f'.repeat(16) } = {}) {
  const p = new EventEmitter();
  Object.assign(p, { id, advertisement: { localName: 'TM-ONE', serviceUuids: [bluetooth.SERVICE] }, connected: false, lines: [], writes: [] });
  const tx = new EventEmitter();
  tx.uuid = bluetooth.TX;
  tx.subscribeAsync = async () => { tx.subscribed = true; };
  let buffer = '';
  const notify = (text) => { for (const piece of bluetooth.pieces(text)) setImmediate(() => tx.emit('data', piece, true)); };
  const rx = {
    uuid: bluetooth.RX,
    async writeAsync(data, withoutResponse) {
      if (!p.connected) throw new Error('not connected');
      p.writes.push({ size: data.length, withoutResponse });
      buffer += data.toString();
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        p.lines.push(line);
        if (line === 'nonce') notify(secret ? `nonce ${nonce}\n` : 'unpaired\n');
        else if (line.startsWith('auth ')) {
          const ok = Boolean(secret) && line.slice(5) === bluetooth.proof(secret, nonce);
          notify(ok ? 'auth ok\n' : 'auth failed\n');
          if (!ok) setImmediate(() => p.disconnectAsync());
        } else if (line === 'hello') notify('tm-one 1 0.4.0\n');
      }
    },
  };
  p.connectAsync = async () => { p.connected = true; };
  p.disconnectAsync = async () => {
    if (!p.connected) return;
    p.connected = false;
    setImmediate(() => p.emit('disconnect'));
  };
  p.discoverSomeServicesAndCharacteristicsAsync = async (services) => {
    assert.deepEqual(services, [bluetooth.SERVICE]);
    return { services: [], characteristics: [rx, tx] };
  };
  return p;
}

test('bluetooth: proves the secret, then carries the link\'s lines like a serial port', async () => {
  const secret = 'ab'.repeat(16);
  const cube = fakeCube({ secret });
  const port = await bluetooth.connect(cube, secret, { timeout: 200 });
  assert.deepEqual(cube.lines, ['nonce', `auth ${bluetooth.proof(secret, '0f'.repeat(16))}`]);

  const states = [];
  const l = new link.Link({ onStatus: (s) => states.push(s.state), keepalive: 1000 });
  l.show({ bands: ['thinking', 'done', 'waiting', 'thinking'], global: 'waiting' });
  await l.attach('bluetooth:cube-1', async () => port);
  await wait(30);
  assert.deepEqual(states, ['connecting', 'ready']);
  assert.equal(l.status.version, '0.4.0');
  assert.deepEqual(cube.lines.slice(2), ['hello', 'show thinking done waiting thinking', 'led waiting']);
  assert.ok(cube.writes.every((w) => w.size <= bluetooth.PIECE && w.withoutResponse === false), 'small pieces, each acknowledged');

  await l.close();
  assert.deepEqual(cube.lines.slice(-3), ['show idle', 'led idle', 'bye'], 'goodbye written before letting go');
  await wait(10);
  assert.equal(cube.connected, false);
  assert.equal(l.status.state, 'off');
});

test('bluetooth: a cube never paired, or paired with another computer, turns the app away', async () => {
  await assert.rejects(bluetooth.connect(fakeCube({ secret: null }), 'ab'.repeat(16), { timeout: 200 }), { code: 'unpaired' });
  const other = fakeCube({ secret: 'cd'.repeat(16) });
  await assert.rejects(bluetooth.connect(other, 'ab'.repeat(16), { timeout: 200 }), { code: 'denied' });
  await wait(10);
  assert.equal(other.connected, false, 'let go');

  const silent = fakeCube();
  silent.discoverSomeServicesAndCharacteristicsAsync = async () => ({ services: [], characteristics: [] });
  await assert.rejects(bluetooth.connect(silent, 'ab'.repeat(16)), { code: 'not-a-cube' });
  assert.equal(silent.connected, false);
});

test('bluetooth: a port that loses its cube closes, and writes after that fail', async () => {
  const secret = 'ab'.repeat(16);
  const cube = fakeCube({ secret });
  const port = await bluetooth.connect(cube, secret, { timeout: 200 });
  const closed = new Promise((r) => port.once('close', r));
  cube.disconnectAsync();
  await closed;
  const error = await new Promise((r) => port.write('show done\n', r));
  assert.match(error.message, /closed/);
});

/** noble, with the cubes it finds while scanning. power(state) plays an adapter change. */
function fakeNoble(cubes) {
  const noble = new EventEmitter();
  Object.assign(noble, { state: 'unknown', scans: 0, scanning: false });
  noble.startScanningAsync = async (uuids) => {
    assert.deepEqual(uuids, [bluetooth.SERVICE]);
    noble.scans += 1;
    noble.scanning = true;
    for (const c of cubes) setImmediate(() => { if (noble.scanning) noble.emit('discover', c); });
  };
  noble.stopScanningAsync = async () => { noble.scanning = false; };
  noble.power = (state) => { noble.state = state; noble.emit('stateChange', state); };
  return noble;
}

test('bluetooth: looks for the paired cube, passes over one that isn\'t its own, and looks again once it leaves', async () => {
  const secret = 'ab'.repeat(16);
  const stranger = fakeCube({ id: 'neighbour', secret: 'cd'.repeat(16) });
  const mine = fakeCube({ id: 'mine', secret });
  const noble = fakeNoble([stranger, mine]);
  let loads = 0;
  const states = [];
  const ports = [];
  const radio = new bluetooth.Radio({
    load: () => { loads += 1; return noble; },
    onStatus: (s) => states.push(s.refused ? `${s.state} (${s.refused})` : s.state),
    onPort: (port, peripheral) => ports.push([port, peripheral.id]),
    retry: 5, timeout: 200,
  });
  assert.equal(loads, 0, 'Bluetooth untouched until a cube is paired');
  radio.start(secret);
  assert.equal(loads, 1);
  await wait(10);
  assert.equal(noble.scans, 0, 'waits for the adapter');
  noble.power('poweredOn');
  await wait(80);
  assert.deepEqual(ports.map(([, id]) => id), ['mine']);
  assert.equal(radio.ports.size, 1);
  assert.equal(radio.status.state, 'searching', 'looks on for other cubes, until told to stop');
  assert.deepEqual(states.slice(0, 4), ['searching', 'connecting', 'searching (denied)', 'connecting']);
  assert.equal(stranger.lines.filter((l) => l === 'nonce').length, 1, 'the neighbour\'s cube is asked once, then left alone');

  mine.disconnectAsync();  // out of reach
  await wait(80);
  assert.deepEqual(ports.map(([, id]) => id), ['mine', 'mine'], 'found again');

  radio.stop();
  assert.equal(radio.status.state, 'connected', 'the connection stays with the link until it lets go');
  ports[1][0].close();
  await wait(10);
  assert.equal(radio.status.state, 'off');
  const scans = noble.scans;
  await wait(30);
  assert.equal(noble.scans, scans, 'no more searching once stopped');
});

test('bluetooth: takes a cube back by id when the adapter returns, though it no longer advertises', async () => {
  const secret = 'ab'.repeat(16);
  const mine = fakeCube({ id: 'mine', secret });
  const noble = fakeNoble([mine]);
  noble.connectAsync = async (id) => { assert.equal(id, 'mine'); await mine.connectAsync(); return mine; };
  const ports = [];
  const radio = new bluetooth.Radio({ load: () => noble, onPort: (port, p) => ports.push(p.id), retry: 5, timeout: 200 });
  radio.start(secret);
  noble.power('poweredOn');
  await wait(60);
  assert.deepEqual(ports, ['mine']);

  // The adapter drops: the link goes, and the cube, still connected on the Mac's side, stays silent.
  noble.startScanningAsync = async () => { noble.scans += 1; noble.scanning = true; };
  noble.power('poweredOff');
  mine.disconnectAsync();
  await wait(20);
  noble.power('poweredOn');
  await wait(80);
  assert.deepEqual(ports, ['mine', 'mine'], 'connected again without seeing it advertise');
  assert.equal(radio.ports.size, 1);
  radio.stop();
});

test('bluetooth: holds a connection to each cube, and leaves alone the ones reached otherwise', async () => {
  const secret = 'ab'.repeat(16);
  const desk = fakeCube({ id: 'desk', secret });
  const studio = fakeCube({ id: 'studio', secret });
  const kitchen = fakeCube({ id: 'kitchen', secret });
  const noble = fakeNoble([desk, studio, kitchen]);
  const ports = [];
  const radio = new bluetooth.Radio({ load: () => noble, onPort: (port, p) => ports.push(p.id), retry: 5, timeout: 200 });
  radio.skip(['kitchen']);  // on USB
  radio.start(secret);
  noble.power('poweredOn');
  await wait(120);
  assert.deepEqual(ports.sort(), ['desk', 'studio']);
  assert.equal(kitchen.lines.length, 0, 'never asked');
  radio.stop();
  assert.equal(radio.status.state, 'connected', 'two connections, no search');
});

test('bluetooth: says why the cube can\'t be reached', async () => {
  const noble = fakeNoble([]);
  const radio = new bluetooth.Radio({ load: () => noble });
  radio.start('ab'.repeat(16));
  noble.power('unauthorized');
  assert.deepEqual(radio.status, { state: 'unauthorized' });
  noble.power('poweredOff');
  assert.deepEqual(radio.status, { state: 'powered-off' });
  noble.power('poweredOn');
  await wait(10);
  assert.deepEqual(radio.status, { state: 'searching' });
  radio.stop();
  assert.deepEqual(radio.status, { state: 'off' });

  const missing = new bluetooth.Radio({ load: () => { throw new Error('Cannot find module \'@stoprocent/noble\''); } });
  missing.start('ab'.repeat(16));
  assert.equal(missing.status.state, 'unavailable');
  assert.equal(missing.prepare(), false, 'not tried again');
});

test('bluetooth: quitting lets go of noble, so that the app can exit', async () => {
  const noble = fakeNoble([]);
  let stops = 0;
  noble.stop = () => { stops += 1; };
  const radio = new bluetooth.Radio({ load: () => noble, retry: 5 });
  radio.start('ab'.repeat(16));
  noble.power('poweredOn');
  radio.shutdown();
  assert.equal(stops, 1);
  assert.equal(noble.listenerCount('stateChange') + noble.listenerCount('discover'), 0, 'no callback after that');
  await wait(20);
  assert.equal(noble.scans <= 1, true, 'no new search');
  radio.shutdown();
  assert.equal(stops, 1, 'once');

  const unstarted = fakeNoble([]);
  unstarted.stop = () => { throw new Error('NobleMac::Stop: BLEManager has already been cleaned up'); };
  const quiet = new bluetooth.Radio({ load: () => unstarted });
  quiet.prepare();
  assert.doesNotThrow(() => quiet.shutdown());
  assert.doesNotThrow(() => new bluetooth.Radio().shutdown(), 'never loaded');
});

// ------------------------------------------------------------------ what to say about the cube (lib/view.js)
const BOARD = { path: '/dev/tty.usbmodem1', name: 'usbmodem1', vendorId: '303a', productId: '1001' };

test('view: a cube in a few words for the menu, a sentence and what to do for the window', () => {
  const ready = { board: BOARD, via: 'usb', link: { state: 'ready', version: '0.4.0' }, wireless: 'paired' };
  assert.deepEqual(view.link(ready), {
    tone: 'ok', short: 'Cube connected', sub: 'USB · Firmware 0.4.0', title: 'Connected over USB',
    detail: 'Paired: unplug it, it carries on over Bluetooth.', aside: 'Firmware 0.4.0', tip: BOARD.path,
  });
  assert.equal(view.link({ ...ready, board: null, via: 'bluetooth' }).title, 'Connected over Bluetooth');
  const old = { link: { state: 'incompatible', version: '0.0.9', update: 'firmware' } };
  assert.equal(view.link({ ...old, board: BOARD, via: 'usb' }).detail, 'Flash it again: sh firmware/flash.sh, from the repository.');
  assert.match(view.link({ ...old, via: 'bluetooth' }).detail, /^Plug it in, then: Flash it again/, 'the same state over Bluetooth, one text');
  assert.equal(view.link({ via: 'bluetooth', link: { state: 'no-firmware' } }).short, 'Cube not answering', 'a cube that answered the proof, not hello');
  assert.equal(view.link({ board: BOARD, via: 'usb', link: { state: 'error', message: 'Resource busy' } }).detail, 'Resource busy');
  assert.equal(view.link({ paired: true, bluetooth: { state: 'searching', refused: 'denied' } }).retry, true);
  assert.equal(view.link({ usbError: 'no serialport' }).detail, 'no serialport');
  assert.equal(view.link({}).short, 'Not plugged in');
  assert.equal(view.via(ready), 'USB');
  assert.equal(view.via({ ...ready, board: null, via: 'bluetooth' }), 'Bluetooth');
  assert.equal(view.via({ ...ready, link: { state: 'connecting' } }), '', 'not reached yet');
});

test('view: all the cubes in a few words, for the sidebar', () => {
  const ready = { board: BOARD, via: 'usb', link: { state: 'ready', version: '0.6.0' }, wireless: 'paired', paired: true };
  const away = { board: null, via: null, link: { state: 'off' }, paired: true, bluetooth: { state: 'searching' } };
  assert.deepEqual(view.summary({ cubes: [] }), { tone: '', short: 'No cube yet', sub: 'Plug one in over USB' });
  assert.equal(view.summary({ cubes: [ready] }).short, 'Cube connected');
  assert.equal(view.summary({ cubes: [away] }).short, 'Looking for the cube…');
  assert.equal(view.summary({ cubes: [ready, ready, ready] }).short, '3 cubes connected');
  assert.equal(view.summary({ cubes: [ready, away] }).short, '1 of 2 cubes connected');
  assert.equal(view.summary({ cubes: [away, away], bluetooth: { state: 'powered-off' } }).short, 'Bluetooth is off');
  assert.equal(view.summary({ cubes: [away, away], bluetooth: { state: 'searching' } }).short, 'Looking for the cubes…');
  assert.equal(view.summary({ cubes: [], boards: [{ board: BOARD, via: 'usb', link: { state: 'no-firmware' } }] }).short, 'No TM-ONE firmware');
  assert.equal(view.summary({ cubes: [{ ...ready, flash: { state: 'flashing', to: '0.6.0', progress: 0.5 } }, ready] }).short, 'Updating a cube…');
});

test('view: the connection adds the firmware the app can write', () => {
  const ready = { board: BOARD, via: 'usb', link: { state: 'ready', version: '0.4.0' } };
  const offer = { action: 'update', from: '0.4.0', to: '0.5.0', usb: true, required: false };
  assert.equal(view.connection(ready).update, undefined);
  assert.equal(view.connection({ ...ready, offer }).update, 'Update the Cube');
  const old = { board: BOARD, via: 'usb', link: { state: 'incompatible', version: '0.0.9', update: 'firmware' }, offer: { ...offer, from: '0.0.9', required: true } };
  const v = view.connection(old);
  assert.deepEqual([v.update, v.retry, v.byHand], ['Update the Cube', false, false], 'too old to talk to: the update replaces flashing by hand');
  const bare = view.connection({ board: BOARD, via: 'usb', link: { state: 'no-firmware' }, offer: { action: 'install', to: '0.5.0', usb: true } });
  assert.equal(bare.update, 'Install TM-ONE');
  assert.equal(view.connection({ ...ready, board: null, via: 'bluetooth', offer: { ...offer, usb: false } }).detail, 'Firmware 0.5.0 is available: plug the cube in to update it.');
  const second = view.connection({ ...ready, needsId: true, offer: { ...offer, required: true } });
  assert.deepEqual([second.tone, second.short, second.update], ['warn', 'Needs an update', 'Update the Cube'], 'a second cube that can\'t say which one it is');
  assert.match(second.title, /Firmware 0\.4\.0 can't run next to another cube/);
  assert.equal(view.connection({ ...ready, flash: { state: 'flashing', to: '0.5.0', progress: 0.416 } }).aside, '42 %');
  assert.equal(view.connection({ ...ready, flash: { state: 'failed', to: '0.5.0', message: 'Timed out.' } }).update, 'Try Again');
});

// ------------------------------------------------------------------ jump to a session (lib/focus.js)
test('focus: the session\'s tab in Terminal by its tty, any other app as a whole', async () => {
  const calls = [];
  const run = (answers) => (cmd, args, _o, cb) => { calls.push([cmd, args.at(-1)]); setImmediate(() => cb(null, answers.shift() || '')); };
  const mac = (answers) => ({ platform: 'darwin', run: run(answers) });
  assert.equal(await focus({ tty: '/dev/ttys003', app: 'com.apple.Terminal' }, mac(['found'])), true);
  assert.deepEqual(calls, [['osascript', '/dev/ttys003']], 'the tty as the script\'s argument');
  calls.length = 0;
  assert.equal(await focus({ tty: '/dev/ttys003', app: 'com.apple.Terminal' }, mac(['missing', ''])), true);
  assert.deepEqual(calls, [['osascript', '/dev/ttys003'], ['open', 'com.apple.Terminal']], 'tab gone: the app all the same');
  calls.length = 0;
  assert.equal(await focus({ tty: '/dev/ttys003', app: 'com.microsoft.VSCode' }, mac([''])), true);
  assert.deepEqual(calls, [['open', 'com.microsoft.VSCode']]);
  calls.length = 0;
  assert.equal(await focus({ tty: '/dev/ttys003', app: 'com.googlecode.iterm2' }, mac([''])), true);
  assert.deepEqual(calls, [['open', 'com.googlecode.iterm2']], 'another terminal: the app as a whole');
  assert.equal(await focus({ tty: '', app: '' }, mac([])), false, 'a session started before TM-ONE: nowhere to go');
  assert.equal(await focus({ app: 'com.apple.Terminal' }, { platform: 'linux', run: run([]) }), false, 'macOS only');
  assert.deepEqual(plan({ tty: '/dev/ttys1" & quit', app: 'com.apple.Terminal' }), ['open', ['-b', 'com.apple.Terminal']], 'a strange tty never reaches the script');
  assert.equal(plan({ app: 'x" & do shell script "y' }), null);
});

test('focus: a session that doesn\'t know where it runs, found among the running agents by its folder', async () => {
  const PS = [
    '  1     0 ??       /sbin/launchd',
    ' 10     1 ??       /Applications/Visual Studio Code.app/Contents/MacOS/Code',
    ' 11    10 ??       /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)',
    ' 12    11 ??       /Users/me/.vscode/extensions/claude-code/native-binary/claude',
    ' 20     1 ??       /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    ' 21    20 ttys004  login',
    ' 22    21 ttys004  -zsh',
    ' 23    22 ttys004  claude',
    ' 24    22 ttys005  codex',
  ].join('\n');
  const LSOF = 'p12\nfcwd\nn/work/a\np23\nfcwd\nn/work/b\np24\nfcwd\nn/work/b\n';
  const ids = { '/Applications/Visual Studio Code.app/Contents/Info.plist': 'com.microsoft.VSCode', '/System/Applications/Utilities/Terminal.app/Contents/Info.plist': 'com.apple.Terminal' };
  const asked = [];
  const run = (cmd, args, _o, cb) => {
    asked.push(cmd);
    const out = cmd === 'ps' ? PS : cmd === 'lsof' ? LSOF : ids[args.at(-1)] || '';
    setImmediate(() => cb(null, out));
  };
  assert.deepEqual(await locate({ key: 'claude:a', agent: 'claude', cwd: '/work/a' }, [], { run }), { app: 'com.microsoft.VSCode' });
  assert.deepEqual(await locate({ key: 'claude:b', agent: 'claude', cwd: '/work/b' }, [], { run }), { tty: '/dev/ttys004', app: 'com.apple.Terminal' });
  assert.deepEqual(await locate({ key: 'codex:b', agent: 'codex', cwd: '/work/b' }, [], { run }), { tty: '/dev/ttys005', app: 'com.apple.Terminal' }, 'by its agent');
  assert.deepEqual(await locate({ key: 'claude:b', agent: 'claude', cwd: '/work/b' }, [{ key: 'claude:x', tty: '/dev/ttys004' }], { run }), {}, 'a terminal another session holds');
  assert.deepEqual(await locate({ key: 'claude:c', agent: 'claude', cwd: '/work/c' }, [], { run }), {}, 'no agent in its folder');
  asked.length = 0;
  assert.deepEqual(await locate({ key: 'claude:a', agent: 'claude', cwd: '' }, [], { run }), {});
  assert.deepEqual(asked, [], 'no folder: nothing to look for');
});

// ------------------------------------------------------------------ the cubes, over USB or Bluetooth (lib/cubes.js)
/** The radio's part: records what the fleet asks of it; port() hands over a connection, as bluetooth.js does once it proved the secret. */
function fakeRadio(options) {
  const radio = { calls: [], skipped: [] };
  for (const m of ['prepare', 'start', 'stop', 'retry', 'shutdown']) radio[m] = () => { radio.calls.push(m); };
  radio.skip = (ids) => { radio.skipped = ids; };
  radio.port = (port, id = 'peripheral-1') => options.onPort(port, { id });
  return radio;
}

/**
 * Cubes with simulated hardware: the real links (link.js) over fake serial ports, a fake radio,
 * USB and flasher. `ports`: each path's fakePort options, read when it opens. plug(boards) stands
 * for usb.js.
 */
const rigs = [];
test.after(() => Promise.all(rigs.map((r) => r.fleet.close())));  // the links' keepalives would keep the tests running

const A = 'a1a1a1a1a1a1';
const B = 'b2b2b2b2b2b2';
const board = (n) => ({ path: `/dev/cu.usbmodem${n}`, name: `cu.usbmodem${n}`, vendorId: '303a', productId: '1001', serial: '' });

function fleetRig({ ports = {}, bundled = null, confirm, flash = async () => {}, registry = null, pairing = null } = {}) {
  const dir = tmp();
  if (registry) fs.writeFileSync(path.join(dir, 'cubes.json'), JSON.stringify(registry));
  if (pairing) fs.writeFileSync(path.join(dir, 'cube.json'), JSON.stringify(pairing));
  let watcher;
  let radio;
  const opened = {};
  const events = [];
  const fleet = new Fleet({
    registryFile: path.join(dir, 'cubes.json'), pairingFile: path.join(dir, 'cube.json'), bundled, confirm, restart: 10, read: () => [], flash,
    makeLink: (o) => new link.Link({
      ...o, helloTimeout: 40, idTimeout: 30, keepalive: 1000,
      open: async (p) => { const port = fakePort(ports[p] || {}); (opened[p] = opened[p] || []).push(port); return port; },
    }),
    makeRadio: (o) => { radio = fakeRadio(o); return radio; },
    watch: (o) => { watcher = o; return { stop() {} }; },
  });
  for (const e of ['ready', 'added', 'plugged', 'unplugged', 'offer', 'updated', 'renamed']) {
    fleet.on(e, (x, y) => events.push([e, typeof x === 'object' && x ? (x.name || x.to || JSON.stringify(x)) : x, y].filter((v) => v !== undefined).join(' ')));
  }
  fleet.start();
  const rig = {
    fleet, radio, opened, events, dir,
    plug: (boards, initial = false) => watcher.onChange(boards, [], initial),
    last: (p) => (opened[p] || []).at(-1),
  };
  rigs.push(rig);
  return rig;
}

const cubeIn = (r, id) => r.fleet.status.cubes.find((c) => c.id === id);
const lines = (port) => port.written.join('');

test('cubes: every cube spins while a session is dragged, faster under it', async () => {
  const r = fleetRig({ ports: { [board(1).path]: { hello: 'tm-one 1 0.7.0', id: A }, [board(2).path]: { hello: 'tm-one 1 0.7.0', id: B } } });
  r.plug([board(1), board(2)], true);
  await wait(30);
  r.fleet.spin(true);
  r.fleet.spin(true, B);
  assert.match(lines(r.last(board(1).path)), /spin slow\n$/);
  assert.match(lines(r.last(board(2).path)), /spin slow\nspin fast\n$/);
  r.fleet.spin(false);
  assert.match(lines(r.last(board(2).path)), /show idle\nled idle\n$/);
});

test('cubes: two cubes plugged in, each with its name, the display for the sessions on it, and its sound', async () => {
  const r = fleetRig({ ports: { [board(1).path]: { hello: 'tm-one 1 0.6.0', id: A }, [board(2).path]: { hello: 'tm-one 1 0.6.0', id: B } } });
  r.plug([board(1), board(2)], true);
  await wait(30);
  assert.deepEqual(r.fleet.status.cubes.map((c) => [c.id, c.name, c.via, c.link.state, c.paired]), [[A, 'Cube', 'usb', 'ready', true], [B, 'Cube 2', 'usb', 'ready', true]]);
  assert.deepEqual(r.fleet.ids, [A, B]);
  assert.equal(r.fleet.status.newcomer, B, 'the last to join, until it is named');
  assert.ok(r.last(board(1).path).written.some((l) => /^pair [0-9a-f]{32}\n$/.test(l)), 'given the secret');
  assert.deepEqual(r.events.filter((e) => e.startsWith('added')), [`added ${A}`, `added ${B}`]);

  r.fleet.show({ cubes: [{ id: A, bands: ['waiting'], global: 'waiting' }, { id: B, bands: ['done', 'thinking'], global: 'thinking' }] });
  assert.match(lines(r.last(board(1).path)), /show waiting\nled waiting\n$/);
  assert.match(lines(r.last(board(2).path)), /show done thinking\nled thinking\n$/);
  r.fleet.sound(A, 'chime');
  assert.ok(r.last(board(1).path).written.includes('sound chime\n'));
  assert.equal(r.last(board(2).path).written.includes('sound chime\n'), false, 'only the cube the session is on');
  r.fleet.preview(B, 'error');
  assert.match(lines(r.last(board(2).path)), /show error\nled error\n$/, 'a light tried on one cube');
  r.fleet.preview(null, null);
  assert.match(lines(r.last(board(2).path)), /show done thinking\nled thinking\n$/, 'given back');

  r.fleet.configure(B, { name: '  Studio  ', finish: 'chalk', sound: true });
  assert.deepEqual([cubeIn(r, B).name, cubeIn(r, B).finish, cubeIn(r, B).sound, cubeIn(r, B).named], ['Studio', 'chalk', true, true]);
  assert.equal(r.fleet.status.newcomer, null, 'named');
  assert.equal(r.fleet.configure(B, { finish: 'gold' }) && cubeIn(r, B).finish, 'chalk', 'an unknown finish is left out');
  const saved = JSON.parse(fs.readFileSync(path.join(r.dir, 'cubes.json'), 'utf8'));
  assert.deepEqual(saved.cubes.map((c) => c.name), ['Cube', 'Studio']);
  assert.match(saved.secret, /^[0-9a-f]{32}$/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(r.dir, 'cubes.json')).mode & 0o777, 0o600, 'it holds the secret');
});

test('cubes: unplugged, a paired cube carries on over Bluetooth; plugged in again, USB wins', async () => {
  const r = fleetRig({ ports: { [board(1).path]: { hello: 'tm-one 1 0.6.0', id: A } } });
  r.plug([board(1)], true);
  await wait(30);
  assert.ok(r.radio.calls.includes('prepare'), 'macOS asks for Bluetooth while the cube is in front of the user');
  assert.equal(r.radio.calls.at(-1), 'stop', 'every paired cube is reached: no search');
  r.plug([]);
  assert.deepEqual(r.events.filter((e) => e.startsWith('unplugged')), ['unplugged Cube']);
  assert.equal(cubeIn(r, A).via, null);
  assert.equal(r.radio.calls.at(-1), 'start', 'looked for over Bluetooth');

  const air = fakePort({ hello: 'tm-one 1 0.6.0', id: A });
  r.radio.port(air, 'peripheral-a');
  await wait(30);
  assert.deepEqual([cubeIn(r, A).via, cubeIn(r, A).link.state], ['bluetooth', 'ready']);
  assert.ok(air.written.includes('hello\n') && air.written.includes('id\n'), 'the same lines over Bluetooth');
  assert.equal(r.radio.calls.at(-1), 'stop');

  r.plug([board(1)]);
  await wait(30);
  assert.equal(air.closed, true, 'the Bluetooth connection let go');
  assert.equal(air.written.some((l) => l.includes('bye')), false, 'without bye: USB drives it now');
  assert.equal(cubeIn(r, A).via, 'usb');
  assert.deepEqual(r.radio.skipped, ['peripheral-a'], 'not looked for over Bluetooth while it is on USB');
  const late = fakePort({ hello: 'tm-one 1 0.6.0', id: A });
  r.radio.port(late, 'peripheral-a');
  assert.equal(late.closed, true, 'a connection to it found meanwhile is turned down');
  assert.equal(r.fleet.status.cubes.length, 1);
});

test('cubes: one found over Bluetooth that can\'t be talked to is left alone until Try Again', async () => {
  const r = fleetRig({ registry: { secret: 'ab'.repeat(16), cubes: [{ id: A, name: 'Desk', paired: true, named: true }] } });
  r.plug([], true);
  assert.equal(r.radio.calls.at(-1), 'start');
  r.radio.port(fakePort({ hello: 'tm-one 2 9.0.0' }), 'peripheral-x');
  await wait(20);
  assert.equal(r.fleet.status.boards[0].link.state, 'incompatible', 'shown, as something nearby');
  assert.deepEqual(r.radio.skipped, ['peripheral-x'], 'no search for it again and again');
  r.fleet.retry();
  assert.deepEqual(r.radio.calls.slice(-2), ['retry', 'start']);
  assert.deepEqual(r.radio.skipped, []);
  assert.deepEqual(r.fleet.status.boards, []);
});

test('cubes: the cube paired before several cubes keeps working, and a second one without an id waits for its update', async () => {
  const r = fleetRig({
    pairing: { secret: 'cd'.repeat(16), paired: true },
    bundled: { version: '0.6.0', pin: 'D0' },
    ports: { [board(1).path]: { hello: 'tm-one 1 0.5.1' }, [board(2).path]: { hello: 'tm-one 1 0.5.1' } },
  });
  assert.deepEqual(r.fleet.status.cubes, [], 'not listed before it answers: the window shows no cube');
  assert.equal(r.fleet.registry.legacy, true, 'looked for, from cube.json');
  assert.equal(r.radio.calls.at(-1), 'start', 'over Bluetooth, with the old secret');
  r.plug([board(1)], true);
  await wait(30);
  assert.deepEqual(r.fleet.status.cubes.map((c) => [c.id, c.name, c.paired, c.named]), [['legacy', 'Cube', true, true]], 'the cube the user had: nothing to name');
  assert.equal(r.fleet.status.newcomer, null);
  assert.equal(r.fleet.registry.legacy, false);
  assert.equal(cubeIn(r, 'legacy').link.state, 'ready');
  assert.ok(r.last(board(1).path).written.includes(`pair ${'cd'.repeat(16)}\n`), 'the same secret as before');
  r.plug([board(1), board(2)]);
  await wait(30);
  assert.equal(r.fleet.status.cubes.length, 1);
  const [second] = r.fleet.status.boards;
  assert.equal(second.needsId, true);
  assert.deepEqual(second.offer, { action: 'update', from: '0.5.1', to: '0.6.0', usb: true, required: true });
  assert.match(view.connection(second).title, /can't run next to another cube/);
});

test('cubes: writes the firmware on one cube, then talks to it again; the legacy cube takes its id', async () => {
  const written = [];
  const ports = { [board(1).path]: { hello: 'tm-one 1 0.5.1' } };
  const r = fleetRig({
    pairing: { secret: 'cd'.repeat(16), paired: true },
    ports,
    bundled: { version: '0.6.0', pin: 'D0' },
    flash: async ({ path: p, onProgress }) => {
      written.push(p);
      onProgress(0.5);
      onProgress(1);
      ports[board(1).path] = { hello: 'tm-one 1 0.6.0', id: A };  // what the board runs once restarted
    },
  });
  r.plug([board(1)], true);
  await wait(30);
  r.fleet.configure('legacy', { name: 'Desk', finish: 'signal' });
  assert.deepEqual(cubeIn(r, 'legacy').offer, { action: 'update', from: '0.5.1', to: '0.6.0', usb: true, required: false });
  const progress = [];
  r.fleet.on('change', () => { const c = r.fleet.status.cubes[0]; if (c && c.flash) progress.push(c.flash.progress ?? c.flash.state); });
  await r.fleet.update('legacy');
  assert.deepEqual(written, [board(1).path]);
  assert.ok(r.opened[board(1).path][0].written.at(-1).endsWith('bye\n'), 'the port let go first');
  assert.deepEqual([...new Set(progress.filter((p) => typeof p === 'number'))], [0, 0.5, 1]);
  assert.deepEqual(r.events.filter((e) => /^(offer|updated)/.test(e)), ['offer 0.6.0 Cube', 'updated 0.6.0 Desk']);
  await wait(60);
  assert.deepEqual(r.fleet.status.cubes.map((c) => [c.id, c.name, c.finish, c.link.state]), [[A, 'Desk', 'signal', 'ready']], 'the same cube, with its id now');
  assert.ok(r.events.includes(`renamed ${A}`), 'its sessions follow it (main.js)');
  assert.equal(cubeIn(r, A).flash, null, 'done, once it answers');
});

test('cubes: TM-ONE goes on a bare board only once confirmed', async () => {
  const asked = [];
  let answer = false;
  let flashes = 0;
  const r = fleetRig({
    ports: { [board(1).path]: { firmware: false } },
    bundled: { version: '0.6.0', pin: 'D0' },
    confirm: async (b, firmware) => { asked.push(`${b.name} ${firmware.pin}`); return answer; },
    flash: async () => { flashes += 1; },
  });
  r.plug([board(1)], true);
  await wait(60);
  const [bare] = r.fleet.status.boards;
  assert.equal(bare.link.state, 'no-firmware');
  assert.deepEqual(bare.offer, { action: 'install', to: '0.6.0', usb: true });
  assert.deepEqual(r.fleet.status.cubes, [], 'not a cube yet');
  await r.fleet.update(bare.key);
  assert.deepEqual([asked, flashes], [['cu.usbmodem1 D0'], 0]);
  answer = true;
  await r.fleet.update(bare.key);
  assert.equal(flashes, 1);
});

test('cubes: forgotten, a cube leaves the registry and isn\'t looked for again; not while it is plugged in', async () => {
  const r = fleetRig({ ports: { [board(1).path]: { hello: 'tm-one 1 0.6.0', id: A } } });
  const ids = [];
  r.fleet.on('registry', (x) => ids.push(x));
  r.plug([board(1)], true);
  await wait(30);
  assert.equal(await r.fleet.forget(A), false, 'plugged in: it would join again at once');
  r.plug([]);
  r.radio.port(fakePort({ hello: 'tm-one 1 0.6.0', id: A }), 'peripheral-a');
  await wait(30);
  assert.equal(cubeIn(r, A).via, 'bluetooth');
  assert.equal(await r.fleet.forget(A), true);
  assert.deepEqual(r.fleet.status.cubes, []);
  assert.deepEqual(ids, [[A], []]);
  assert.equal(r.radio.calls.at(-1), 'stop', 'no cube left to look for');
  assert.deepEqual(r.radio.skipped, ['peripheral-a']);
  const back = fakePort({ hello: 'tm-one 1 0.6.0', id: A });
  r.radio.port(back, 'peripheral-a');
  assert.equal(back.closed, true, 'not taken back over Bluetooth');
  r.plug([board(1)]);
  await wait(30);
  assert.deepEqual(r.fleet.ids, [A], 'plugged in again: it joins again');
});

test('cubes: the registry keeps the cubes it can read, and the secret', () => {
  const dir = tmp();
  const file = path.join(dir, 'cubes.json');
  fs.writeFileSync(file, JSON.stringify({ secret: 'ef'.repeat(16), cubes: [
    { id: A, name: 'Desk', finish: 'chalk', sound: true, named: true, paired: true },
    { id: 'Not An Id', name: 'x' }, { id: A, name: 'twice' }, { id: B, name: '', finish: 'gold' }, null,
  ] }));
  assert.deepEqual(loadRegistry(file), { secret: 'ef'.repeat(16), legacy: false, cubes: [
    { id: A, name: 'Desk', finish: 'chalk', sound: true, named: true, paired: true, seen: false },
    { id: B, name: 'Cube', finish: 'graphite', sound: false, named: false, paired: false, seen: false },
  ] });
  // The old pairing's cube, listed by an early 0.11 build though it never answered: looked for, not listed.
  fs.writeFileSync(file, JSON.stringify({ secret: 'ef'.repeat(16), cubes: [{ id: 'legacy', name: 'Cube', paired: true }] }));
  assert.deepEqual(loadRegistry(file), { secret: 'ef'.repeat(16), legacy: true, cubes: [] });
  fs.writeFileSync(file, JSON.stringify({ secret: 'ef'.repeat(16), cubes: [{ id: 'legacy', name: 'Desk', paired: true, seen: true }] }));
  assert.deepEqual(loadRegistry(file).cubes.map((c) => c.name), ['Desk'], 'one that answered stays');
  fs.writeFileSync(file, '{ damaged');
  assert.deepEqual(loadRegistry(file), { secret: null, cubes: [], legacy: false });
  assert.deepEqual(loadRegistry(path.join(dir, 'none.json'), path.join(dir, 'none-either.json')), { secret: null, cubes: [], legacy: false });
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

// ------------------------------------------------------------------ log
test('log: dated lines, a fresh file past its size, never an error', () => {
  const dir = path.join(tmp(), 'Logs', 'TM-ONE');
  const at = new Date('2026-12-01T20:00:00Z');
  const log = journal.open(dir, { max: 160, now: () => at });
  log('hub listening on localhost:4747');
  log('claude  tm-one             → thinking  (PreToolUse)');
  assert.equal(fs.readFileSync(path.join(dir, 'tm-one.log'), 'utf8'),
    '2026-12-01T20:00:00.000Z hub listening on localhost:4747\n2026-12-01T20:00:00.000Z claude  tm-one             → thinking  (PreToolUse)\n');
  log('cube link: ready, firmware 0.1.0');
  assert.match(fs.readFileSync(path.join(dir, 'tm-one.old.log'), 'utf8'), /hub listening/, 'the previous one is kept');
  assert.equal(fs.readFileSync(path.join(dir, 'tm-one.log'), 'utf8'), '2026-12-01T20:00:00.000Z cube link: ready, firmware 0.1.0\n');
  assert.equal(journal.open(path.join(dir, 'tm-one.log', 'nope'))('x'), undefined, 'unwritable: nothing thrown');
});

test('log: the files named hub.log up to 0.2.0 are removed, the current one kept', () => {
  const dir = path.join(tmp(), 'Logs', 'TM-ONE');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['hub.log', 'hub.old.log', 'tm-one.log']) fs.writeFileSync(path.join(dir, name), 'earlier\n');
  journal.open(dir, { now: () => new Date('2026-12-01T20:00:00Z') })('app started');
  assert.deepEqual(fs.readdirSync(dir), ['tm-one.log']);
  assert.equal(fs.readFileSync(path.join(dir, 'tm-one.log'), 'utf8'), 'earlier\n2026-12-01T20:00:00.000Z app started\n');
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

test('core: the packaged app carries the hub it runs and everything the installer copies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'package.json'), 'utf8'));
  const packed = pkg.build.extraResources.flatMap((r) => (r.filter
    ? r.filter.map((f) => path.posix.join(r.to.replace(/^core\/?/, ''), f))
    : [r.to.replace(/^core\//, '')]));
  for (const f of [...require('../hooks/installer').APP_FILES, 'hub/server.js', 'src/state.js', 'src/states.js']) assert.ok(packed.includes(f), f);
});

test('core: the packaged app carries the cube\'s firmware where lib/firmware.js looks for it', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'package.json'), 'utf8'));
  const entry = pkg.build.extraResources.find((r) => r.from === 'firmware');
  assert.ok(entry, 'desktop/firmware/, built by scripts/firmware.js');
  assert.equal(entry.to, 'firmware');
  assert.deepEqual(entry.filter, ['manifest.json', '*.bin']);
  assert.equal(pkg.build.npmRebuild, false, 'serialport, noble: their prebuilt N-API binaries');
});


// ---------------------------------------------------------------- debug (menu bar › Debug)
const debug = require('../desktop/lib/debug');

test('debug: on from a clone, off once packaged, TM_ONE_DEBUG overrides', () => {
  assert.equal(debug.enabled(false, {}), true);
  assert.equal(debug.enabled(true, {}), false);
  assert.equal(debug.enabled(true, { TM_ONE_DEBUG: '1' }), true);
  assert.equal(debug.enabled(false, { TM_ONE_DEBUG: '0' }), false);
});

test('debug: every option renders in the window and the menu', () => {
  const real = {
    hub: true, hubError: null, display: null, tools: [], running: {}, version: '0.9.0',
    cubes: [], boards: [], bluetooth: { state: 'off' }, usbError: null, newcomer: null,
    firmware: { version: '0.6.0', pin: 'D0' }, update: null,
  };
  for (const [group, { options }] of Object.entries(debug.GROUPS)) {
    for (const option of Object.keys(options)) {
      const s = debug.apply(real, debug.choose(debug.CHOICES, `${group}:${option}`));
      for (const c of [...s.cubes, ...s.boards]) assert.ok(view.connection(c).short, `${group}:${option}`);
      assert.ok(view.summary(s).short, `${group}:${option}`);
      assert.ok(menu.template(s).length, `${group}:${option}`);
      assert.ok(s.cubes.every((c) => debug.simulatedTarget(c.id)), `${group}:${option}: its cubes are made up`);
    }
  }
});

test('debug: a firmware update, a new TM-ONE, and the real status untouched', () => {
  const real = { version: '0.9.0', firmware: { version: '0.6.0' }, cubes: [], boards: [] };
  const s = debug.apply(real, { app: 'available', cube: 'update' });
  assert.deepEqual(s.cubes[0].offer, { action: 'update', from: '0.5.0', to: '0.6.0', usb: true, required: false }, 'on a Desk made up for it');
  assert.equal(s.update.version, '0.10.0');
  assert.equal(view.connection(s.cubes[0]).update, 'Update the Cube');
  assert.deepEqual(real.cubes, []);
  assert.equal(debug.apply(real).debug, false);
  assert.equal(debug.choose(debug.CHOICES, 'cube:nope'), debug.CHOICES);
  assert.equal(debug.simulatedTarget('debug-desk'), true);
  assert.equal(debug.simulatedTarget('usb:debug-board'), true);
  assert.equal(debug.simulatedTarget('a1a1a1a1a1a1'), false, 'a real cube');
});

test('debug: several cubes, each step of Add a cube, and the first cube\'s own options', () => {
  const real = { version: '0.9.0', firmware: { version: '0.6.0' }, cubes: [], boards: [], display: { mode: 'priority', sessions: [], cubes: [] } };
  const three = debug.apply(real, { cubes: 'three' });
  assert.deepEqual(three.cubes.map((c) => [c.name, view.via(c)]), [['Desk', 'USB'], ['Studio', 'Bluetooth'], ['Kitchen', 'Bluetooth']]);
  assert.deepEqual(three.cubes.map((c) => c.finish), ['graphite', 'chalk', 'signal']);
  assert.equal(view.summary(three).short, '3 cubes connected');
  assert.deepEqual(debug.apply(real, { cubes: 'two' }).cubes.map((c) => [c.name, view.via(c)]), [['Desk', 'USB'], ['Studio', 'Bluetooth']]);
  assert.equal(view.summary(debug.apply(real, { cubes: 'away' })).short, '2 of 3 cubes connected');
  assert.equal(debug.apply(real, { cubes: 'legacy' }).boards[0].needsId, true);
  assert.equal(debug.apply(real, { cubes: 'many' }).cubes.length, 6);
  assert.deepEqual(debug.apply(real, { cubes: 'none' }).cubes, []);
  const outdated = debug.apply(real, { cubes: 'outdated' });
  assert.deepEqual(outdated.cubes.map((c) => [c.name, c.offer.usb]), [['Desk', true], ['Studio', true], ['Kitchen', false]]);
  assert.equal(debug.offersFirmware({ cubes: 'outdated', cube: 'real' }, 'debug-desk'), true);
  assert.equal(debug.offersFirmware({ cubes: 'outdated', cube: 'real' }, 'debug-studio'), false, 'played on the first cube only');
  assert.equal(debug.apply(real, { cubes: 'three', cube: 'bt-off' }).cubes[0].bluetooth.state, 'powered-off', 'on the first cube');

  assert.deepEqual(debug.apply(real, { adding: 'waiting' }).adding, { step: 1, id: null });
  assert.equal(debug.apply(real, { adding: 'bare' }).boards[0].offer.action, 'install');
  const naming = debug.apply(real, { cubes: 'one', adding: 'naming' });
  assert.deepEqual(naming.adding, { step: 2, id: 'debug-new' });
  assert.deepEqual(naming.cubes.map((c) => [c.name, c.named]), [['Desk', true], ['Cube 2', false]]);
  assert.equal(view.via(debug.apply(real, { adding: 'wireless-done' }).cubes.at(-1)), 'Bluetooth');
});

test('debug: the cube\'s three groups are one choice, and sessions look like the hub\'s, on the cubes shown', () => {
  let c = debug.choose(debug.CHOICES, 'cubeBluetooth:bt-off');
  assert.equal(c.cube, 'bt-off');
  c = debug.choose(c, 'cubeFirmware:update');
  assert.equal(c.cube, 'update');
  assert.equal(debug.choose(c, 'cube:real').cube, 'real');
  assert.equal(debug.choose(c, 'cube:bt-off').cube, 'bt-off', 'the window sends the key');
  assert.equal(debug.choose(c, 'cube:nope'), c);
  const real = { version: '0.9.0', cubes: [], boards: [], display: { mode: 'priority', sessions: [], cubes: [] } };
  const bands = debug.apply(real, { cubes: 'three', sessions: 'bands' }).display;
  assert.deepEqual(bands.cubes[0], { id: 'debug-desk', mode: 'bands', global: 'waiting', bands: ['thinking', 'waiting', 'done', 'thinking'] }, 'Split, on the first cube');
  const ignored = debug.apply(real, { sessions: 'ignored' }).display;
  assert.equal(ignored.global, 'thinking', 'ignored sessions don\'t light anything');
  assert.ok(debug.apply(real, { sessions: 'errors' }).display.sessions.every((x) => x.state === 'error'));
  const spread = debug.apply(real, { cubes: 'three', sessions: 'spread' }).display;
  assert.deepEqual([...new Set(spread.sessions.map((x) => x.cube))].sort(), ['', 'debug-desk', 'debug-kitchen', 'debug-studio']);
  assert.ok(debug.apply(real, { cubes: 'three', sessions: 'untracked' }).display.sessions.every((x) => x.cube === ''));
  const mixed = debug.apply({ ...real, display: { mode: 'priority', cubes: [], sessions: [{ key: 'claude:x', state: 'thinking', tracked: true, cube: 'a1a1a1a1a1a1' }] } }, { cubes: 'one' });
  assert.equal(mixed.display.sessions[0].cube, '', 'a real session, next to simulated cubes: on none of them');
});

test('absence: a cube out of reach for a while lets its sessions go, a short gap or an update doesn\'t', () => {
  const a = new Absence(20000);
  const ready = { link: { state: 'ready' }, board: { path: '/dev/x' } };
  const away = { link: { state: 'off' } };
  assert.deepEqual(a.check([{ id: 'desk', ...ready }], 0), []);
  assert.equal(a.countdown('desk'), null, 'within reach: no countdown');
  assert.deepEqual(a.check([{ id: 'desk', ...away }], 1000), [], 'just gone');
  assert.deepEqual(a.countdown('desk'), { at: 21000, of: 20000 });
  assert.deepEqual(a.check([{ id: 'desk', link: { state: 'ready' }, via: 'bluetooth' }], 15000), [], 'back over Bluetooth in time');
  assert.deepEqual(a.check([{ id: 'desk', ...away }], 16000), []);
  assert.deepEqual(a.check([{ id: 'desk', ...away }], 36000), ['desk'], 'gone for 20 s');
  assert.deepEqual(a.check([{ id: 'desk', ...away }], 60000), [], 'reported once');
  assert.equal(a.countdown('desk'), null, 'already let go');
  assert.deepEqual(a.check([{ id: 'desk', ...ready }], 61000), []);
  assert.deepEqual(a.check([{ id: 'desk', ...away, flash: { state: 'flashing' } }], 62000), [], 'being updated');
  assert.deepEqual(a.check([{ id: 'desk', ...away, flash: { state: 'flashing' } }], 99000), []);
});

test('bluetooth: a cube that never finishes connecting does not hang the search', async () => {
  let dropped = 0;
  const peripheral = {
    id: 'stuck',
    connectAsync: () => new Promise(() => {}),
    disconnectAsync: async () => { dropped += 1; },
  };
  await assert.rejects(bluetooth.connect(peripheral, 'ab'.repeat(16), { timeout: 20 }), { code: 'timeout' });
  assert.equal(dropped, 1);
});
