'use strict';
/**
 * Talks to the cube over Bluetooth Low Energy while it isn't plugged in (PROTOCOL.md, "Bluetooth").
 *
 * Plugged in over USB, the cube is paired with this app: the app gives it a secret (`pair`, see
 * link.js), kept on both sides. Unplugged, the app looks for a cube advertising the TM-ONE service,
 * connects, and proves it holds the secret (`nonce`, then `auth`): a cube paired with another
 * computer refuses it, and the app looks further. Once in, the connection behaves like the USB
 * serial port (write, drain, close, and 'data', 'close' events): link.js speaks the same lines over it.
 *
 * `@stoprocent/noble` is only loaded once a cube is paired: macOS asks for Bluetooth access then,
 * not before. Everything here can be tested without it.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

/** noble's spelling of a UUID: lowercase, no dashes. */
const compact = (uuid) => String(uuid || '').replace(/-/g, '').toLowerCase();

// The same UUIDs as firmware/tm-one/tm-one.ino.
const UUIDS = {
  service: 'cbc98235-219d-4ac6-bb2e-d0f030589ea2',
  rx: 'cbc98236-219d-4ac6-bb2e-d0f030589ea2',  // app → cube: write
  tx: 'cbc98237-219d-4ac6-bb2e-d0f030589ea2',  // cube → app: notify
};
const SERVICE = compact(UUIDS.service);
const RX = compact(UUIDS.rx);
const TX = compact(UUIDS.tx);
const PIECE = 20;  // what any BLE connection carries in one write; the cube puts the lines back together
const SECRET = /^[0-9a-f]{32}$/;

const coded = (code, message) => Object.assign(new Error(message), { code });

// ---------------------------------------------------------------- pairing
/** A new secret for `pair`: 16 random bytes, in hex. */
function newSecret() {
  return crypto.randomBytes(16).toString('hex');
}

/** The answer to the cube's `nonce`: HMAC-SHA256(secret, nonce as written), in hex. */
function proof(secret, nonce) {
  return crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(String(nonce)).digest('hex');
}

/** The pairing, in the app's data folder. secret: given to the cube over USB. paired: a cube took it. */
function loadPairing(file) {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* never paired */ }
  const secret = typeof saved.secret === 'string' && SECRET.test(saved.secret) ? saved.secret : null;
  return { secret, paired: Boolean(secret) && saved.paired === true };
}

/** Writes the pairing, readable by this user only. Still returns it if writing fails. */
function savePairing(file, pairing) {
  const next = { secret: pairing.secret, paired: Boolean(pairing.paired) };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  } catch { /* kept for this run only */ }
  return next;
}

// ---------------------------------------------------------------- the connection
/** The text, in pieces that fit any BLE write. */
function pieces(text, size = PIECE) {
  const bytes = Buffer.from(String(text), 'utf8');
  const out = [];
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size));
  return out;
}

/** Whether a discovered peripheral advertises the TM-ONE service. */
function isCube(peripheral) {
  const ad = (peripheral && peripheral.advertisement) || {};
  return (ad.serviceUuids || []).map(compact).includes(SERVICE);
}

/** A connected cube, used like a serial port by link.js. */
class Port extends EventEmitter {
  constructor(peripheral, rx, tx) {
    super();
    this.peripheral = peripheral;
    this.rx = rx;
    this.tx = tx;
    this.closed = false;
    this.queue = Promise.resolve();
    this.onData = (data) => this.emit('data', data);
    this.onDisconnect = () => this.end();
    tx.on('data', this.onData);
    peripheral.once('disconnect', this.onDisconnect);
  }

  /** Sends the text in order, piece by piece, each one acknowledged; cb(error) once all of it went. */
  write(text, cb) {
    const send = async () => {
      if (this.closed) throw new Error('Bluetooth connection closed');
      for (const piece of pieces(text)) await this.rx.writeAsync(piece, false);
    };
    this.queue = this.queue.then(send).then(
      () => { if (cb) cb(); },
      (e) => { if (cb) cb(e); else this.emit('error', e); },
    );
  }

  /** cb() once everything written so far has gone. */
  drain(cb) {
    this.queue.then(() => cb());
  }

  close() {
    if (this.closed) return;
    this.peripheral.disconnectAsync().catch(() => { /* already gone */ });
    this.end();
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    this.tx.removeListener('data', this.onData);
    this.peripheral.removeListener('disconnect', this.onDisconnect);
    this.emit('close');
  }
}

/** The cube's next line that passes `test`, or an error after `timeout` ms or once it disconnects. */
function expectLine(port, test, timeout) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const finish = (fn, value) => {
      clearTimeout(timer);
      port.removeListener('data', onData);
      port.removeListener('close', onClose);
      fn(value);
    };
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (test(line)) { finish(resolve, line); return; }
      }
      if (buffer.length > 1024) buffer = '';
    };
    const onClose = () => finish(reject, coded('closed', 'The cube disconnected'));
    const timer = setTimeout(() => finish(reject, coded('timeout', 'The cube did not answer')), timeout);
    port.on('data', onData);
    port.once('close', onClose);
  });
}

/**
 * Connects to a cube and proves this app holds its secret. Resolves with a Port, ready for hello.
 * Rejects with error.code 'unpaired' (never plugged in over USB), 'denied' (paired with another
 * computer), 'not-a-cube' (no TM-ONE service), 'timeout', 'closed', or noble's own errors.
 */
async function connect(peripheral, secret, { timeout = 5000 } = {}) {
  // A cube that half-answers must not hang the search for good: every step is bounded.
  const within = (promise, what) => {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(coded('timeout', `The cube did not ${what}`)), timeout * 2);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  };
  try {
    await within(peripheral.connectAsync(), 'connect');
  } catch (e) {
    peripheral.disconnectAsync().catch(() => { /* already gone */ });
    throw e;
  }
  let port = null;
  try {
    const { characteristics } = await within(
      peripheral.discoverSomeServicesAndCharacteristicsAsync([SERVICE], [RX, TX]), 'show its service');
    const rx = characteristics.find((c) => compact(c.uuid) === RX);
    const tx = characteristics.find((c) => compact(c.uuid) === TX);
    if (!rx || !tx) throw coded('not-a-cube', 'No TM-ONE service');
    port = new Port(peripheral, rx, tx);
    await within(tx.subscribeAsync(), 'subscribe');
    const send = (text) => new Promise((resolve, reject) => port.write(text, (e) => (e ? reject(e) : resolve())));

    const challenge = expectLine(port, (l) => /^nonce [0-9a-f]{32}$/.test(l) || l === 'unpaired', timeout);
    await send('nonce\n');
    const nonce = await challenge;
    if (nonce === 'unpaired') throw coded('unpaired', 'This cube isn\'t paired yet: plug it in over USB once');

    const verdict = expectLine(port, (l) => l === 'auth ok' || l === 'auth failed', timeout);
    await send(`auth ${proof(secret, nonce.slice('nonce '.length))}\n`);
    if (await verdict !== 'auth ok') throw coded('denied', 'This cube is paired with another computer');
    return port;
  } catch (e) {
    if (port) port.close(); else peripheral.disconnectAsync().catch(() => { /* already gone */ });
    throw e;
  }
}

// ---------------------------------------------------------------- the search
const ADAPTER = { unauthorized: 'unauthorized', poweredOff: 'powered-off', unsupported: 'unavailable' };
const REFUSALS = ['denied', 'unpaired', 'not-a-cube'];

/**
 * Looks for this app's cubes while they are wanted (start → stop), and hands over each connection it
 * gets: several at once, one per cube. A cube that refuses this app is left alone for a while: it
 * belongs to someone else nearby. Its owner says which cubes it already reaches otherwise (skip):
 * those are left alone too, so that USB wins.
 *
 * onStatus({ state, refused? }), state: 'off' | 'searching' | 'connecting' | 'connected' (not
 *   searching, with connections) | 'unauthorized' (macOS denied access) | 'powered-off'
 *   | 'unavailable' (no Bluetooth, or noble missing)
 *   refused: 'denied' | 'unpaired', the last cube that turned this app away while searching.
 * onPort(port, peripheral): an authenticated connection; the search goes on while it is wanted.
 */
class Radio {
  constructor({
    load = () => require('@stoprocent/noble'),
    onStatus = () => {}, onPort = () => {}, log = () => {},
    retry = 2000, forget = 60000, timeout = 5000,
  } = {}) {
    Object.assign(this, { load, onStatus, onPort, log, retryDelay: retry, forget, timeout });
    this.noble = null;
    this.secret = null;
    this.wanted = false;
    this.busy = false;     // connecting to a cube
    this.ports = new Map();    // peripheral id → the connection handed over
    this.mine = new Set();     // peripheral ids that gave a connection once: asked for by id when the adapter is back
    this.skipped = new Set();  // peripheral ids of cubes reached otherwise (USB)
    this.timer = null;
    this.refused = new Map();  // peripheral id → until when it is left alone
    this.lastRefusal = null;
    this.status = { state: 'off' };
  }

  /** Loads Bluetooth without looking for anything yet: on macOS, the first time asks for access. */
  prepare() {
    if (this.noble) return true;
    if (this.status.state === 'unavailable') return false;
    try {
      this.noble = this.load();
    } catch (e) {
      this.set({ state: 'unavailable', message: e.message });
      return false;
    }
    this.noble.on('stateChange', (state) => this.adapter(state));
    this.noble.on('discover', (peripheral) => { this.found(peripheral); });
    return true;
  }

  /** Looks for the cube paired with `secret`, until stop(). */
  start(secret) {
    if (secret !== this.secret) this.refused.clear();
    this.secret = secret;
    if (this.wanted) return;
    this.wanted = true;
    this.lastRefusal = null;
    if (this.prepare()) this.next(0);
  }

  /** Stops looking. The connections already handed over stay with their owner (link.js closes them). */
  stop() {
    if (!this.wanted) return;
    this.wanted = false;
    clearTimeout(this.timer);
    this.stopScanning();
    if (!this.busy && this.searchState()) this.idle();
  }

  /** The peripherals not to connect to (ids): cubes this app reaches over USB. */
  skip(ids) {
    this.skipped = new Set(ids || []);
  }

  /**
   * The app is quitting: lets go of Bluetooth for good, after the link said bye. Otherwise noble's
   * native side is torn down with Node's environment, and its thread-safe callback deadlocks there:
   * the app stops responding but never exits, and keeps its single-instance lock.
   */
  shutdown() {
    this.wanted = false;
    clearTimeout(this.timer);
    const noble = this.noble;
    this.noble = null;
    if (!noble) return;
    noble.removeAllListeners();
    try { noble.stop(); } catch { /* never started: nothing to let go of */ }
  }

  /** Try Again: every cube gets a new chance. */
  retry() {
    this.refused.clear();
    this.lastRefusal = null;
    if (this.wanted) this.next(0);
  }

  // ---------------------------------------------------------------- internals
  set(status) {
    if (JSON.stringify(status) === JSON.stringify(this.status)) return;
    this.status = status;
    this.onStatus(status);
  }

  /** Whether the status is about the search, not about the adapter. */
  searchState() {
    return ['off', 'searching', 'connecting', 'connected'].includes(this.status.state);
  }

  searching() {
    this.set(this.lastRefusal ? { state: 'searching', refused: this.lastRefusal } : { state: 'searching' });
  }

  /** Not searching: connected to some cubes, or off. */
  idle() {
    this.set({ state: this.ports.size ? 'connected' : 'off' });
  }

  adapter(state) {
    if (ADAPTER[state]) {
      this.stopScanning();
      this.set({ state: ADAPTER[state] });
      return;
    }
    if (state !== 'poweredOn') return;  // unknown, resetting: wait for the next change
    if (!this.wanted) { this.idle(); return; }
    this.next(0);
    this.reclaim();
  }

  /**
   * A cube we had can stay connected on macOS' side after the adapter dropped (it then stops
   * advertising, so no search finds it). Connecting to it by id takes it back without a scan.
   * Bounded: a cube that is really gone just fails, and the search goes on.
   */
  async reclaim() {
    const noble = this.noble;
    if (!noble || typeof noble.connectAsync !== 'function') return;
    for (const id of [...this.mine]) {
      if (!this.wanted || this.busy || noble.state !== 'poweredOn') return;
      if (this.ports.has(id) || this.skipped.has(id) || (this.refused.get(id) || 0) > Date.now()) continue;
      let timer;
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer')), this.timeout * 2); });
      let peripheral;
      try {
        peripheral = await Promise.race([noble.connectAsync(id), late]);
      } catch (e) {
        this.log(`bluetooth: cube ${id}: not reclaimed by id: ${e.message}`);
        continue;
      } finally {
        clearTimeout(timer);
      }
      if (!peripheral) continue;
      await this.take(peripheral);
      // Refused, or taken by another path meanwhile: this connection is of no use.
      if (!this.ports.has(id)) peripheral.disconnectAsync().catch(() => { /* already gone */ });
    }
  }

  next(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.scan(), delay);
  }

  async scan() {
    if (!this.wanted || this.busy || !this.noble || this.noble.state !== 'poweredOn') return;
    this.searching();
    try {
      // Duplicates on: a cube seen once (while busy, skipped or refused) is reported again when it
      // comes back, e.g. after a power cycle; found() drops the ones it doesn't want.
      await this.noble.startScanningAsync([SERVICE], true);
    } catch (e) {
      this.log(`bluetooth: scan failed: ${e.message}`);
      if (this.wanted) this.next(this.retryDelay);
    }
  }

  stopScanning() {
    if (this.noble) this.noble.stopScanningAsync().catch(() => { /* not scanning */ });
  }

  async found(peripheral) {
    if (!isCube(peripheral)) return;
    await this.take(peripheral);
  }

  /** Connects to a peripheral that is a cube, proves the secret, hands the connection over. */
  async take(peripheral) {
    if (!this.wanted || this.busy) return;
    if (this.ports.has(peripheral.id) || this.skipped.has(peripheral.id)) return;
    if ((this.refused.get(peripheral.id) || 0) > Date.now()) return;
    this.busy = true;
    this.stopScanning();
    this.set({ state: 'connecting' });
    let port;
    try {
      port = await connect(peripheral, this.secret, { timeout: this.timeout });
    } catch (e) {
      this.busy = false;
      this.log(`bluetooth: cube ${peripheral.id}: ${e.message}`);
      if (REFUSALS.includes(e.code)) {
        this.refused.set(peripheral.id, Date.now() + this.forget);
        if (e.code !== 'not-a-cube') this.lastRefusal = e.code;
      }
      if (this.wanted) { this.searching(); this.next(this.retryDelay); } else this.idle();
      return;
    }
    this.busy = false;
    if (!this.wanted) { port.close(); this.idle(); return; }
    const id = peripheral.id;
    this.ports.set(id, port);
    this.mine.add(id);
    this.lastRefusal = null;
    this.set({ state: 'connected' });
    port.once('close', () => {
      if (this.ports.get(id) === port) this.ports.delete(id);
      if (!this.wanted) { if (!this.busy) this.idle(); return; }
      this.searching();
      this.next(this.retryDelay);
      this.reclaim();
    });
    this.onPort(port, peripheral);
    // Other cubes may still be missing: look on, until the owner says stop.
    if (this.wanted) this.next(this.retryDelay);
  }
}

module.exports = {
  UUIDS, SERVICE, RX, TX, PIECE,
  newSecret, proof, loadPairing, savePairing, pieces, isCube, connect, expectLine, Port, Radio,
};
