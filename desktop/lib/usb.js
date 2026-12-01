'use strict';
/**
 * Finds the cube on USB.
 *
 * The XIAO ESP32-S3 shows up as a serial port with Espressif's vendor id (0x303A).
 * Any ESP32 board has that id: the link (link.js) then asks the board whether it runs
 * the TM-ONE firmware. A port named "TM-ONE" (a future firmware using its own USB
 * descriptors) wins over any other Espressif board.
 *
 * `serialport` is only loaded by the default lister, so this module can be tested without it.
 */
const ESPRESSIF = '303a';

const hex = (id) => String(id || '').toLowerCase().replace(/^0x/, '').padStart(4, '0');
const named = (port) => /tm-?one/i.test([port.manufacturer, port.product, port.friendlyName, port.pnpId].filter(Boolean).join(' '));

/** The cube among the serial ports: a port named TM-ONE first, then any Espressif board. */
function findCube(ports) {
  const boards = (ports || []).filter((p) => hex(p.vendorId) === ESPRESSIF);
  return boards.find(named) || boards[0] || null;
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
  };
}

function listPorts() {
  return require('serialport').SerialPort.list();
}

/**
 * Polls the serial ports. Calls onChange(cube, before, initial) when the cube appears,
 * disappears or moves to another port; `initial` is true for the first check.
 * A failing lister (serialport missing) calls onError once and keeps the last known state.
 */
function watch({ list = listPorts, interval = 2000, onChange, onError } = {}) {
  let current = null;
  let first = true;
  let failed = false;
  let timer = null;
  let stopped = false;

  async function tick() {
    let cube = current;
    try {
      cube = describe(findCube(await list()));
      failed = false;
    } catch (e) {
      if (!failed && onError) onError(e);
      failed = true;
    }
    if (first || (cube && cube.path) !== (current && current.path)) {
      const before = current;
      current = cube;
      if (onChange) onChange(cube, before, first);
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

module.exports = { findCube, describe, watch, ESPRESSIF };
