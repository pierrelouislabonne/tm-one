'use strict';
// The cube's firmware as the app carries it, the release's guard on its version, and the flasher,
// without esptool-js, serialport or Electron: each is replaced by a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const script = require('../scripts/firmware');
const firmware = require('../desktop/lib/firmware');
const flasher = require('../desktop/lib/flasher');

const ROOT = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-firmware-'));
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

// ------------------------------------------------------------------ the release's guard
test('firmware: its version and protocol, read from the sketch', () => {
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const { version, protocol } = script.readSketch(source);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(protocol, require('../desktop/lib/link').PROTOCOL, 'the protocol the app speaks');
  assert.throws(() => script.readSketch('void setup() {}'), /VERSION or PROTOCOL not found/);
});

test('firmware: the same states as the app, in the same order', () => {
  // The cube ignores a whole show or led line with a state it doesn't know (stateFromName).
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const names = /const char \*NAMES\[\] = \{([^}]*)\}/.exec(source)[1].match(/"(\w+)"/g).map((n) => n.slice(1, -1));
  assert.deepEqual(names, require('../src/states').STATES);
  assert.match(source, /for \(uint8_t i = 0; i < STATE_COUNT; i\+\+\) if \(!strcmp\(name, NAMES\[i\]\)\)/, 'stateFromName goes through all of them');
  assert.match(source, /const uint8_t STATE_COUNT = sizeof\(NAMES\) \/ sizeof\(NAMES\[0\]\);/);
});

test('firmware: shows error from the version the app sends it to', () => {
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const { version } = script.readSketch(source);
  const { forFirmware } = require('../desktop/lib/link');
  assert.equal(forFirmware('error', version), 'error', `firmware ${version} gets error`);
  assert.equal(forFirmware('error', '0.4.3'), 'waiting', 'an older one, waiting in its place');
  assert.match(source, /case ERROR:/, 'with a light of its own');
});

test('firmware: the loop reads the clock after the lines, which stamp themselves with millis()', () => {
  // Read before, `now` could be older than lastMessage: `now - lastMessage` wraps around (uint32_t)
  // and the cube drops its display for the white dot, at random.
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const loop = /\nvoid loop\(\) \{([\s\S]*?)\n\}/.exec(source)[1];
  const clock = loop.indexOf('millis()');
  assert.ok(clock > loop.indexOf('readSerial();') && clock > loop.indexOf('updateBle();'), 'millis() after readSerial() and updateBle()');
  assert.ok(loop.indexOf('readSerial();') >= 0 && loop.indexOf('updateBle();') >= 0);
});

test('firmware: its Bluetooth characteristics pass the BLE library\'s checks', () => {
  // The library refuses a read permission without the Read property, and a write permission without
  // a write property: createCharacteristic() then fails, startBle() stops, and the cube never
  // advertises, while it still works over USB. That is how firmware 0.4.0 to 0.4.2 shipped.
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const made = [...source.matchAll(/createCharacteristic\(\s*\w+\s*,([^,]+),([^)]+)\)/g)];
  assert.equal(made.length, 2, 'RX and TX');
  for (const [call, properties, permissions] of made) {
    if (/\bRead/.test(permissions)) assert.match(properties, /BLEProperty::Read\b/, call);
    if (/\bWrite/.test(permissions)) assert.match(properties, /BLEProperty::Write/, call);
  }
});

test('firmware: built again only when it changed, and only with a new version', () => {
  assert.equal(script.decide({ before: null, changed: true, now: '0.4.0' }), 'build', 'no firmware in the previous release');
  assert.equal(script.decide({ before: '0.4.0', changed: false, now: '0.4.0' }), 'reuse');
  assert.equal(script.decide({ before: '0.4.0', changed: true, now: '0.4.1' }), 'build');
  assert.throws(() => script.decide({ before: '0.4.0', changed: true, now: '0.4.0' }), /VERSION is still 0\.4\.0/);
  assert.throws(() => script.decide({ before: '0.4.0', changed: true, now: '0.3.9' }), /Raise it/);
});

/** What scripts/firmware.js build leaves in desktop/firmware/, with made-up bytes. */
function fakeBuild(version = '0.4.0') {
  const dir = tmp();
  script.PARTS.forEach(([, file], i) => fs.writeFileSync(path.join(dir, file), Buffer.alloc(16 + i, i + 1)));
  const m = script.manifest(dir, { version, protocol: 1 });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  return { dir, m };
}

test('firmware: the manifest gives each part its address, size and SHA-256; the NVS partition is left alone', () => {
  const { dir, m } = fakeBuild();
  assert.equal(m.chip, 'ESP32-S3');
  assert.equal(m.pin, 'D0');
  assert.deepEqual(m.parts.map((p) => [p.file, p.address]),
    [['bootloader.bin', 0x0], ['partitions.bin', 0x8000], ['boot_app0.bin', 0xe000], ['tm-one.bin', 0x10000]]);
  assert.equal(m.parts[0].sha256, sha(fs.readFileSync(path.join(dir, 'bootloader.bin'))));
  // The pairing lives in the NVS partition, 0x9000 to 0xe000: no part may write there.
  for (const p of m.parts) assert.ok(p.address + p.size <= 0x9000 || p.address >= 0xe000, p.file);
});

// ------------------------------------------------------------------ what the app carries
test('firmware: the app reads what it carries, and checks every byte before flashing it', () => {
  const { dir } = fakeBuild('0.5.0');
  const fw = firmware.load(dir);
  assert.equal(fw.version, '0.5.0');
  assert.equal(fw.size, fw.parts.reduce((n, p) => n + p.size, 0));
  const parts = firmware.read(fw);
  assert.deepEqual(parts.map((p) => p.address), [0x0, 0x8000, 0xe000, 0x10000]);
  assert.ok(parts.every((p) => p.data instanceof Uint8Array));

  fs.writeFileSync(path.join(dir, 'tm-one.bin'), Buffer.alloc(19, 9));  // same size, other bytes
  assert.throws(() => firmware.read(fw), /tm-one\.bin is damaged/);
});

test('firmware: no manifest, or one that is wrong, means no firmware', () => {
  assert.equal(firmware.load(tmp()), null, 'a clone where it was never built');
  const { dir, m } = fakeBuild();
  const write = (patch) => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, ...patch }));
  write({ parts: [{ ...m.parts[0], file: '../../etc/x.bin' }] });
  assert.equal(firmware.load(dir), null, 'only plain names in its folder');
  write({ version: 'latest' });
  assert.equal(firmware.load(dir), null);
  write({ parts: [] });
  assert.equal(firmware.load(dir), null);
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{not json');
  assert.equal(firmware.load(dir), null);
});

test('firmware: in the packaged app\'s resources, otherwise desktop/firmware/', () => {
  assert.equal(firmware.firmwareDir(undefined), path.join(ROOT, 'desktop', 'firmware'));
  const resources = tmp();
  assert.equal(firmware.firmwareDir(resources), path.join(ROOT, 'desktop', 'firmware'), 'no copy there');
  fs.mkdirSync(path.join(resources, 'firmware'));
  fs.writeFileSync(path.join(resources, 'firmware', 'manifest.json'), '{}');
  assert.equal(firmware.firmwareDir(resources), path.join(resources, 'firmware'));
});

test('firmware: what to offer for the cube', () => {
  const fw = { version: '0.5.0' };
  const usb = { board: { path: '/dev/cu.usbmodem1' }, via: 'usb' };
  const offer = (link, where = usb) => firmware.offer({ ...where, link }, fw);
  assert.deepEqual(offer({ state: 'ready', version: '0.4.0' }), { action: 'update', from: '0.4.0', to: '0.5.0', usb: true, required: false });
  assert.equal(offer({ state: 'ready', version: '0.5.0' }), null, 'up to date');
  assert.equal(offer({ state: 'ready', version: '0.6.0' }), null, 'newer than the app\'s');
  assert.deepEqual(offer({ state: 'incompatible', version: '0.1.0', update: 'firmware' }),
    { action: 'update', from: '0.1.0', to: '0.5.0', usb: true, required: true });
  assert.equal(offer({ state: 'incompatible', version: '9.0.0', update: 'app' }), null, 'the app is the one to update');
  assert.deepEqual(offer({ state: 'no-firmware' }), { action: 'install', to: '0.5.0', usb: true });
  assert.equal(offer({ state: 'connecting' }), null);

  const air = { board: null, via: 'bluetooth' };
  assert.equal(offer({ state: 'ready', version: '0.4.0' }, air).usb, false, 'over Bluetooth: plug it in first');
  assert.equal(offer({ state: 'no-firmware' }, air), null);
  assert.equal(firmware.offer({ ...usb, link: { state: 'ready', version: '0.1.0' } }, null), null, 'the app carries none');
  assert.equal(firmware.offer({ ...usb, needsId: true, link: { state: 'ready', version: '0.4.0' } }, fw).required, true,
    'a cube that can\'t tell which one it is, next to another: the update is the way in');
});

test('firmware: every function taking a Source is declared after it, before Arduino\'s own prototypes would be', () => {
  // arduino-cli puts the prototypes it writes before the enum Source: one it writes for such a
  // function doesn't compile ("'Source' was not declared"). A prototype of our own stops it writing one.
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const names = [...source.matchAll(/^void (\w+)\([^)]*\bSource\b[^)]*\) \{/gm)].map((m) => m[1]);
  assert.ok(names.includes('sendId') && names.includes('handle'));
  for (const name of names) assert.match(source, new RegExp(`^void ${name}\\([^)]*\\bSource\\b[^)]*\\);$`, 'm'), `${name} is declared`);
});

test('firmware: tells which cube it is, from the version the app asks it to', () => {
  const source = fs.readFileSync(path.join(ROOT, 'firmware', 'tm-one', 'tm-one.ino'), 'utf8');
  const { version } = script.readSketch(source);
  const { tellsId, ID_SINCE } = require('../desktop/lib/link');
  assert.equal(tellsId(version), true, `firmware ${version} is asked its id`);
  assert.equal(tellsId('0.5.1'), false);
  assert.equal(ID_SINCE, '0.6.0');
  // Over Bluetooth, only once the app proved itself: the gate returns before the id.
  const handle = /\nvoid handle\(char \*line, Source from\) \{([\s\S]*?)\n\}/.exec(source)[1];
  assert.ok(handle.indexOf('sendId(from)') > handle.indexOf('if (from == FROM_BLE && !peer.authed)'), 'after the proof');
  assert.match(source, /ESP\.getEfuseMac\(\)/, 'the chip\'s own address');
});

// ------------------------------------------------------------------ the flasher's serial port
/** serialport's SerialPort, recording what it is asked. */
class FakeSerialPort extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.sets = [];
    this.written = [];
    this.updates = [];
    FakeSerialPort.last = this;
  }

  open(cb) { setImmediate(cb); }
  close(cb) { setImmediate(() => { this.emit('close'); cb(); }); }
  set(flags, cb) { this.sets.push(flags); setImmediate(cb); }
  write(data, cb) { this.written.push(Buffer.from(data)); setImmediate(cb); }
  drain(cb) { setImmediate(cb); }
  update(options, cb) { this.updates.push(options); setImmediate(cb); }
}

test('flasher: serialport as a Web Serial port, signals kept as Web Serial keeps them', async () => {
  const device = new flasher.WebSerialPort('/dev/cu.usbmodem1', { vendorId: '303a', productId: '1001' }, { SerialPort: FakeSerialPort });
  assert.deepEqual(device.getInfo(), { usbVendorId: 0x303a, usbProductId: 0x1001 }, 'esptool-js picks the USB-JTAG reset from them');
  assert.equal(device.readable, null, 'closed');
  await device.open({ baudRate: 115200 });
  const port = FakeSerialPort.last;
  assert.equal(port.options.path, '/dev/cu.usbmodem1');

  await device.setSignals({ dataTerminalReady: false });
  await device.setSignals({ requestToSend: false });
  await device.setSignals({ requestToSend: true, break: undefined });
  // serialport's set() would put a signal left out back to true: each call carries both.
  assert.deepEqual(port.sets, [
    { dtr: false, rts: true, brk: false },
    { dtr: false, rts: false, brk: false },
    { dtr: false, rts: true, brk: false },
  ]);

  const reader = device.readable.getReader();
  port.emit('data', Buffer.from([0xc0, 1]));
  port.emit('data', Buffer.from([2, 0xc0]));
  assert.deepEqual([...(await reader.read()).value], [0xc0, 1]);
  assert.deepEqual([...(await reader.read()).value], [2, 0xc0]);
  await reader.cancel();
  assert.notEqual(device.readable, null, 'a new stream after a cancel');

  const writer = device.writable.getWriter();
  await writer.write(new Uint8Array([7, 8]));
  await writer.close();
  assert.deepEqual(port.written.map((b) => [...b]), [[7, 8]]);
  const again = device.writable.getWriter();
  await again.write(new Uint8Array([9]));
  again.releaseLock();
  assert.equal(port.written.length, 2, 'a new stream after a close');

  await device.setBaudRate(921600);
  assert.deepEqual(port.updates, [{ baudRate: 921600 }]);
  await device.close();
  assert.equal(device.readable, null);
  assert.equal(device.writable, null);
  await assert.rejects(device.setSignals({ dataTerminalReady: true }), /closed/);
});

test('flasher: the progress over all the parts, by size', () => {
  const parts = [{ data: new Uint8Array(100) }, { data: new Uint8Array(300) }];
  assert.equal(flasher.overall(parts, 0, 0, 10), 0);
  assert.equal(flasher.overall(parts, 0, 10, 10), 0.25);
  assert.equal(flasher.overall(parts, 1, 5, 10), 0.625);
  assert.equal(flasher.overall(parts, 1, 10, 10), 1);
  assert.equal(flasher.overall(parts, 1, 20, 10), 1, 'never past the end');
});

/** esptool-js, recording what the flasher asks of it. `chip`: what the board turns out to be. */
function fakeEsptool(chip = 'ESP32-S3') {
  const calls = [];
  class Transport {
    constructor(device) { this.device = device; calls.push(['transport', device.getInfo()]); }
    async setDTR(v) { calls.push(['dtr', v]); }
    async setRTS(v) { calls.push(['rts', v]); }
    async disconnect() { calls.push(['disconnect']); }
  }
  class ESPLoader {
    constructor(options) { calls.push(['loader', options.baudrate, options.romBaudrate]); this.chip = null; }
    async main(mode) { calls.push(['main', mode]); this.chip = { CHIP_NAME: chip }; return `${chip} (QFN56) (revision v0.2)`; }
    async writeFlash(options) {
      calls.push(['write', options.fileArray.map((f) => f.address), options.flashSize, options.eraseAll]);
      options.fileArray.forEach((f, i) => { options.reportProgress(i, 0, 10); options.reportProgress(i, 10, 10); });
    }
  }
  return { calls, load: async () => ({ ESPLoader, Transport }) };
}

const PARTS = [{ address: 0x0, data: new Uint8Array(10) }, { address: 0x10000, data: new Uint8Array(30) }];

test('flasher: writes each part at its address, keeps the board\'s flash settings, then restarts it', async () => {
  const esptool = fakeEsptool();
  const progress = [];
  await flasher.flash({ path: '/dev/cu.usbmodem1', usb: { vendorId: '303a', productId: '1001' }, parts: PARTS, load: esptool.load, onProgress: (p) => progress.push(p) });
  assert.deepEqual(esptool.calls, [
    ['transport', { usbVendorId: 0x303a, usbProductId: 0x1001 }],
    ['loader', 115200, 115200],
    ['main', 'default_reset'],
    ['write', [0x0, 0x10000], 'keep', false],
    ['dtr', false], ['rts', true], ['rts', false],  // restart: EN low, then high
    ['disconnect'],
  ]);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]), 'only forward');
});

test('flasher: another chip than an ESP32-S3 is left as it is', async () => {
  const esptool = fakeEsptool('ESP32-C3');
  await assert.rejects(flasher.flash({ path: '/dev/cu.usbmodem1', parts: PARTS, load: esptool.load }), { code: 'wrong-chip' });
  assert.equal(esptool.calls.some(([c]) => c === 'write'), false, 'nothing written');
  assert.deepEqual(esptool.calls.at(-1), ['disconnect'], 'the port is let go');
});

// esptool-js itself, when desktop/ is installed (not in CI's test step, which runs before it).
let esptoolPath = null;
try { esptoolPath = require.resolve('esptool-js', { paths: [path.join(ROOT, 'desktop')] }); } catch { /* not installed */ }

test('flasher: esptool-js takes the Web Serial port as its own', { skip: !esptoolPath && 'desktop/ not installed' }, async () => {
  const { ESPLoader, Transport } = await import(require('node:url').pathToFileURL(esptoolPath).href);
  const device = new flasher.WebSerialPort('/dev/cu.usbmodem1', { vendorId: '303a', productId: '1001' }, { SerialPort: FakeSerialPort });
  const transport = new Transport(device, false);
  assert.equal(transport.getVid(), 0x303a);
  assert.equal(transport.getPid(), 0x1001);
  const loader = new ESPLoader({ transport, baudrate: 115200, romBaudrate: 115200, terminal: { clean() {}, writeLine() {}, write() {} } });
  assert.equal(loader.isUsbJtagSerialPort(), true, 'the XIAO ESP32-S3\'s own USB: its reset sequence');
  await transport.connect(115200);
  await transport.setDTR(false);
  assert.deepEqual(FakeSerialPort.last.sets.at(-1), { dtr: false, rts: true, brk: false });
  await device.close();
});
