'use strict';
/**
 * The cube's firmware this app carries, and when to offer it.
 *
 * Built by scripts/firmware.js into desktop/firmware/ (manifest.json and its parts), copied into the
 * packaged app's resources (Contents/Resources/firmware). Run from a clone without building it, the
 * app carries none: it says so, and firmware/flash.sh remains.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { newer } = require('./updates');

/** Where the firmware is: the packaged app's resources, else desktop/firmware/. */
function firmwareDir(resources = process.resourcesPath) {
  const packaged = resources ? path.join(resources, 'firmware') : null;
  return packaged && fs.existsSync(path.join(packaged, 'manifest.json')) ? packaged : path.join(__dirname, '..', 'firmware');
}

const VERSION = /^\d+\.\d+\.\d+$/;
const FILE = /^[\w.-]+\.bin$/;  // a plain name in that folder, nothing else

/** The firmware in `dir`, from its manifest: { version, protocol, chip, pin, size, parts, dir }, or null. */
function load(dir = firmwareDir()) {
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
  const parts = Array.isArray(m && m.parts) ? m.parts : [];
  const valid = m && VERSION.test(m.version) && Number.isInteger(m.protocol) && parts.length
    && parts.every((p) => FILE.test(p.file) && Number.isInteger(p.address) && p.address >= 0
      && Number.isInteger(p.size) && /^[0-9a-f]{64}$/.test(p.sha256));
  if (!valid) return null;
  return {
    version: m.version,
    protocol: m.protocol,
    chip: m.chip || 'ESP32-S3',
    pin: m.pin || 'D0',
    size: parts.reduce((n, p) => n + p.size, 0),
    parts: parts.map(({ file, address, size, sha256 }) => ({ file, address, size, sha256 })),
    dir,
  };
}

/** The parts' bytes, checked against the manifest: a damaged file is never flashed. */
function read(firmware) {
  return firmware.parts.map((p) => {
    const data = fs.readFileSync(path.join(firmware.dir, p.file));
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    if (data.length !== p.size || sha256 !== p.sha256) throw new Error(`${p.file} is damaged: reinstall TM-ONE`);
    return { address: p.address, data: new Uint8Array(data) };
  });
}

/**
 * What to offer for a cube, from its status (lib/cubes.js), or null:
 *   { action: 'install', to, usb: true }       a board without the TM-ONE firmware, plugged in
 *   { action: 'update', from, to, usb, required }  an older firmware; required when it can't be
 *                                              talked to at all, or when it can't tell which cube
 *                                              it is (needsId) next to another one; usb false:
 *                                              plug it in first
 */
function offer({ link, via, board, needsId = false }, firmware) {
  if (!firmware || !link) return null;
  const usb = Boolean(board) && via === 'usb';
  if (link.state === 'no-firmware') return usb ? { action: 'install', to: firmware.version, usb } : null;
  if (link.state === 'incompatible' && link.update === 'firmware') {
    return { action: 'update', from: link.version, to: firmware.version, usb, required: true };
  }
  if (link.state === 'ready' && newer(firmware.version, link.version)) {
    return { action: 'update', from: link.version, to: firmware.version, usb, required: Boolean(needsId) };
  }
  return null;
}

module.exports = { firmwareDir, load, read, offer };
