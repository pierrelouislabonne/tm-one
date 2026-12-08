'use strict';
/**
 * Finds the cubes on USB.
 *
 * The XIAO ESP32-S3 shows up as a serial port with Espressif's vendor id (0x303A).
 * Any ESP32 board has that id: the link (link.js) then asks each board whether it runs
 * the TM-ONE firmware. A port named "TM-ONE" (a future firmware using its own USB
 * descriptors) comes before any other Espressif board.
 *
 * `serialport` is only loaded by the default lister, so this module can be tested without it.
 */
const ESPRESSIF = '303a';

const hex = (id) => String(id || '').toLowerCase().replace(/^0x/, '').padStart(4, '0');
const named = (port) => /tm-?one/i.test([port.manufacturer, port.product, port.friendlyName, port.pnpId].filter(Boolean).join(' '));

/** The cubes among the serial ports: the ports named TM-ONE first, then any Espressif board. */
function findCubes(ports) {
  const boards = (ports || []).filter((p) => hex(p.vendorId) === ESPRESSIF);
  return [...boards.filter(named), ...boards.filter((p) => !named(p))];
}

/** The first of them, or null. */
function findCube(ports) {
  return findCubes(ports)[0] || null;
}

/** What the window and the menu show: plain data, safe to send to the page. */
function describe(port) {
  if (!port) return null;
  return {
    path: port.path,
    name: String(port.path || '').split(/[\\/]/).pop(),
    named: named(port),
    vendorId: hex(port.vendorId),
    productId: hex(port.productId),
    serial: String(port.serialNumber || ''),
  };
}

function listPorts() {
  return require('serialport').SerialPort.list();
}

const paths = (boards) => boards.map((b) => b.path).sort().join('\n');

/**
 * Polls the serial ports. Calls onChange(boards, before, initial) when a board appears or
 * disappears: every board plugged in now, and the ones before; `initial` is true for the first
 * check. A failing lister (serialport missing) calls onError once and keeps the last known boards.
 */
function watch({ list = listPorts, interval = 2000, onChange, onError } = {}) {
  let current = [];
  let first = true;
  let failed = false;
  let timer = null;
  let stopped = false;

  async function tick() {
    let boards = current;
    try {
      boards = findCubes(await list()).map(describe);
      failed = false;
    } catch (e) {
      if (!failed && onError) onError(e);
      failed = true;
    }
    if (first || paths(boards) !== paths(current)) {
      const before = current;
      current = boards;
      if (onChange) onChange(boards, before, first);
      first = false;
    }
    if (!stopped) timer = setTimeout(tick, interval);
  }

  tick();
  return {
    stop() { stopped = true; clearTimeout(timer); },
    get current() { return current; },
  };
}

module.exports = { findCube, findCubes, describe, watch, ESPRESSIF };
