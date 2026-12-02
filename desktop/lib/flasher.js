'use strict';
/**
 * Writes the TM-ONE firmware onto the cube over USB, with esptool-js (Espressif's flasher).
 *
 * esptool-js talks to a Web Serial port: WebSerialPort gives it one on top of `serialport`.
 * The board is put in its download mode by the USB reset sequence (DTR and RTS), the parts are
 * written at their addresses, then it restarts on the new firmware. The ESP32-S3's download mode
 * is in its ROM: a write cut short leaves a board that can still be flashed again.
 *
 * esptool-js and serialport are only loaded by the app: everything here can be tested without them.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const coded = (code, message) => Object.assign(new Error(message), { code });
const hexId = (id) => (id == null || id === '' ? undefined : parseInt(String(id).replace(/^0x/i, ''), 16));

/**
 * A `serialport` port, as the Web Serial SerialPort that esptool-js expects: open, close, readable,
 * writable, setSignals, getInfo (and setBaudRate). Like Web Serial, a signal left out of setSignals
 * keeps its state: serialport's own set() would put it back to its default.
 */
class WebSerialPort {
  constructor(path, { vendorId, productId } = {}, { SerialPort } = {}) {
    this.path = path;
    this.info = { usbVendorId: hexId(vendorId), usbProductId: hexId(productId) };
    this.SerialPort = SerialPort;
    this.port = null;
    this.signals = { dtr: true, rts: true, brk: false };  // what opening a port asserts
    this._readable = null;
    this._writable = null;
  }

  getInfo() { return { ...this.info }; }

  async open({ baudRate = 115200 } = {}) {
    const SerialPort = this.SerialPort || require('serialport').SerialPort;
    const port = new SerialPort({ path: this.path, baudRate, autoOpen: false });
    await new Promise((resolve, reject) => port.open((e) => (e ? reject(e) : resolve())));
    this.port = port;
    this.signals = { dtr: true, rts: true, brk: false };
    port.once('close', () => { if (this.port === port) this.port = null; });
  }

  async close() {
    const port = this.port;
    this.port = null;
    this._readable = null;
    this._writable = null;
    if (port) await new Promise((resolve) => port.close(() => resolve()));
  }

  /** The bytes received, from now on; a new stream once the previous one was cancelled. */
  get readable() {
    if (!this.port) return null;
    if (!this._readable) {
      const port = this.port;
      let controller;
      const onData = (data) => { try { controller.enqueue(new Uint8Array(data)); } catch { /* cancelled */ } };
      const onClose = () => { try { controller.close(); } catch { /* already closed */ } };
      const stream = new ReadableStream({
        start: (c) => { controller = c; },
        cancel: () => {
          port.removeListener('data', onData);
          port.removeListener('close', onClose);
          if (this._readable === stream) this._readable = null;
        },
      });
      port.on('data', onData);
      port.once('close', onClose);
      this._readable = stream;
    }
    return this._readable;
  }

  /** Each chunk written and drained before the next; a new stream once the previous one was closed. */
  get writable() {
    if (!this.port) return null;
    if (!this._writable) {
      const port = this.port;
      const stream = new WritableStream({
        write: (chunk) => new Promise((resolve, reject) => {
          port.write(Buffer.from(chunk), (e) => (e ? reject(e) : port.drain((d) => (d ? reject(d) : resolve()))));
        }),
        close: () => { if (this._writable === stream) this._writable = null; },
      });
      this._writable = stream;
    }
    return this._writable;
  }

  async setSignals({ dataTerminalReady, requestToSend, break: brk } = {}) {
    if (!this.port) throw new Error('Port closed');
    if (dataTerminalReady !== undefined) this.signals.dtr = Boolean(dataTerminalReady);
    if (requestToSend !== undefined) this.signals.rts = Boolean(requestToSend);
    if (brk !== undefined) this.signals.brk = Boolean(brk);
    const port = this.port;
    await new Promise((resolve, reject) => port.set({ ...this.signals }, (e) => (e ? reject(e) : resolve())));
  }

  /** The USB serial ignores it, but esptool-js asks: changed in place, the port stays open. */
  async setBaudRate(baudRate) {
    const port = this.port;
    if (port) await new Promise((resolve, reject) => port.update({ baudRate }, (e) => (e ? reject(e) : resolve())));
  }
}

/** The share of the whole firmware written, from esptool-js's progress on one of its parts. */
function overall(parts, index, written, total) {
  const size = parts.reduce((n, p) => n + p.data.length, 0) || 1;
  const before = parts.slice(0, index).reduce((n, p) => n + p.data.length, 0);
  const share = total ? Math.min(1, written / total) : 0;
  return Math.min(1, (before + share * ((parts[index] && parts[index].data.length) || 0)) / size);
}

/**
 * Flashes `parts` ([{ address, data }], see firmware.read) onto the board at `path`.
 * onProgress(0…1). Rejects with error.code 'wrong-chip' when the board isn't an ESP32-S3: nothing written.
 * `load`: esptool-js ({ ESPLoader, Transport }); `SerialPort`: serialport's class.
 */
async function flash({
  path, usb = {}, parts, onProgress = () => {}, log = () => {},
  load = () => import('esptool-js'), SerialPort, chip: wanted = 'ESP32-S3',
}) {
  const { ESPLoader, Transport } = await load();
  const device = new WebSerialPort(path, usb, { SerialPort });
  const transport = new Transport(device, false);
  const terminal = { clean() {}, writeLine: (line) => log(`flash: ${line}`), write: () => {} };
  // Over the board's own USB, the baud rate means nothing: the same one throughout, no reopening.
  const loader = new ESPLoader({ transport, baudrate: 115200, romBaudrate: 115200, terminal, debugLogging: false });
  try {
    const description = await loader.main('default_reset');
    const name = loader.chip && loader.chip.CHIP_NAME;
    if (name !== wanted) throw coded('wrong-chip', `This board is ${description || name}, not an ${wanted}: TM-ONE runs on a XIAO ESP32-S3.`);
    onProgress(0);
    await loader.writeFlash({
      fileArray: parts.map(({ address, data }) => ({ address, data })),
      flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep',
      eraseAll: false, compress: true,
      reportProgress: (index, written, total) => onProgress(overall(parts, index, written, total)),
    });
    onProgress(1);
    // Restart on the new firmware: EN low, then high (esptool's hard reset over the board's USB).
    await transport.setDTR(false);
    await transport.setRTS(true);
    await sleep(100);
    await transport.setRTS(false);
  } finally {
    try { await transport.disconnect(); } catch { /* the board restarted: its port went away */ }
  }
}

module.exports = { WebSerialPort, flash, overall };
