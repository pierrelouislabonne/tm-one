#!/usr/bin/env node
'use strict';
/**
 * The cube's firmware as the app carries it (desktop/firmware/, in the app's resources once packaged):
 * compiled only when it changes, and only with a new version, so that the apps offer it.
 *
 *   node scripts/firmware.js version       its version: VERSION in firmware/tm-one/tm-one.ino
 *   node scripts/firmware.js check <tag>   since that release: "reuse" (firmware/tm-one unchanged),
 *                                          "build" (changed, with a new version), or an error
 *                                          (changed, same version: the apps wouldn't offer it)
 *   node scripts/firmware.js build         compiles it into desktop/firmware/
 *
 * build needs arduino-cli and the ESP32 support for Arduino 4.0 or later (firmware/flash.sh installs
 * both): ARDUINO_CLI, or ~/.tm-one/tools/arduino-cli, or arduino-cli on the PATH.
 */
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { newer } = require('../desktop/lib/updates');

const ROOT = path.join(__dirname, '..');
const SKETCH = 'firmware/tm-one';
const SOURCE = `${SKETCH}/tm-one.ino`;
const OUT = path.join(ROOT, 'desktop', 'firmware');
const FQBN = 'esp32:esp32:XIAO_ESP32S3:USBMode=hwcdc,CDCOnBoot=default';
const PIN = 'D0';  // the matrix pin of the firmware the app flashes; another one takes firmware/flash.sh --pin
// What arduino-cli builds → the name the app carries it under, and where it goes in the flash.
// The NVS partition (0x9000, the Bluetooth pairing) is left alone.
const PARTS = [
  ['tm-one.ino.bootloader.bin', 'bootloader.bin', 0x0],
  ['tm-one.ino.partitions.bin', 'partitions.bin', 0x8000],
  ['boot_app0.bin', 'boot_app0.bin', 0xe000],
  ['tm-one.ino.bin', 'tm-one.bin', 0x10000],
];

/** The version and protocol a firmware source declares. */
function readSketch(source) {
  const version = /const char \*VERSION = "(\d+\.\d+\.\d+)";/.exec(source);
  const protocol = /const int PROTOCOL = (\d+);/.exec(source);
  if (!version || !protocol) throw new Error(`${SOURCE}: VERSION or PROTOCOL not found`);
  return { version: version[1], protocol: Number(protocol[1]) };
}

/**
 * Build it again or reuse the last release's? `before`: the version at that release, or null
 * (no firmware there). Throws when it changed but kept its version.
 */
function decide({ changed, before, now }) {
  if (!before) return 'build';
  if (!changed) return 'reuse';
  if (!newer(now, before)) {
    throw new Error(`${SKETCH} changed since the last release, but its VERSION is still ${now}. `
      + `Raise it in ${SOURCE}: the apps only offer a firmware with a newer version.`);
  }
  return 'build';
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** decide(), for the firmware since release `tag` (empty: none yet). */
function check(tag) {
  const now = readSketch(fs.readFileSync(path.join(ROOT, SOURCE), 'utf8')).version;
  if (!tag) return decide({ before: null, now });
  let before = null;
  try { before = readSketch(git(['show', `${tag}:${SOURCE}`])).version; } catch { /* no firmware, or none we can read */ }
  let changed = true;
  try { git(['diff', '--quiet', tag, '--', SKETCH]); changed = false; } catch { /* differs */ }
  return decide({ changed, before, now });
}

/** The manifest the app reads (desktop/lib/firmware.js): each part's address, size and SHA-256. */
function manifest(dir, { version, protocol }) {
  const parts = PARTS.map(([, file, address]) => {
    const data = fs.readFileSync(path.join(dir, file));
    return { file, address, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
  });
  return { version, protocol, chip: 'ESP32-S3', pin: PIN, parts };
}

function findCli() {
  if (process.env.ARDUINO_CLI) return process.env.ARDUINO_CLI;
  const tools = path.join(os.homedir(), '.tm-one', 'tools', 'arduino-cli');
  return fs.existsSync(tools) ? tools : 'arduino-cli';
}

function build({ cli = findCli(), out = OUT } = {}) {
  const declared = readSketch(fs.readFileSync(path.join(ROOT, SOURCE), 'utf8'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-one-firmware-'));
  try {
    execFileSync(cli, ['compile', '--fqbn', FQBN, '--build-property', `compiler.cpp.extra_flags=-DMATRIX_PIN=${PIN}`,
      '--build-path', work, path.join(ROOT, SKETCH)], { stdio: 'inherit' });
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    for (const [from, to] of PARTS) fs.copyFileSync(path.join(work, from), path.join(out, to));
    const m = manifest(out, declared);
    fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`);
    return m;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { readSketch, decide, check, manifest, build, PARTS, PIN };

if (require.main === module) {
  const [command, arg] = process.argv.slice(2);
  try {
    if (command === 'version') console.log(readSketch(fs.readFileSync(path.join(ROOT, SOURCE), 'utf8')).version);
    else if (command === 'check') console.log(check(arg || ''));
    else if (command === 'build') {
      const m = build();
      console.log(`\nFirmware ${m.version} in ${path.relative(ROOT, OUT)}/ (${m.parts.reduce((n, p) => n + p.size, 0)} bytes)`);
    } else {
      console.error('Usage: node scripts/firmware.js version | check <tag> | build');
      process.exit(2);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
