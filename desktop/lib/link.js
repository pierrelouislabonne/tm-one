'use strict';
/**
 * Talks to the cube (PROTOCOL.md, "USB serial"). One text line per message.
 *
 *   app → cube   hello | id | show <state> [<state>…] | led <state> | spin slow|fast | sound chime|ding | bye
 *                pair <secret>                 (USB only: the cube may then be driven over Bluetooth)
 *   cube → app   tm-one <protocol> <version>   (answer to hello) | id <12 hex> (answer to id)
 *                paired (answer to pair)
 *
 * Over USB serial by default. Over Bluetooth, bluetooth.js hands over a connection that behaves
 * like the serial port, already authenticated: the same lines go over it.
 *
 * The answer to hello tells a TM-ONE apart from any other ESP32 board: without it, the port
 * is released for other tools (Arduino, esptool). The display is sent again every 5 s. On quitting,
 * the app says bye: the cube shows its white dot at once. Without bye (a crash, the computer
 * asleep), it does so after 30 s without news.
 * During the setup, preview() lights the cube on its own, over whatever the agents are doing.
 *
 * A firmware ignores a whole show or led line with a state it doesn't know: `error` only goes to
 * firmware ERROR_SINCE or later, older ones get `waiting` in its place.
 *
 * Several cubes: from firmware ID_SINCE, the link asks which cube it reaches (`id`) before it is
 * ready, so that each display goes to its own cube. Older firmware has no id: the link is ready
 * without one.
 */
const { STATES, MAX_BANDS } = require('./core').load('src/states');
const { newer } = require('./updates');

const PROTOCOL = 1;  // the lines of PROTOCOL.md, "USB serial", that this app speaks
const ERROR_SINCE = '0.5.0';  // the first firmware that shows `error` (firmware/tm-one/tm-one.ino)
const ID_SINCE = '0.6.0';     // the first firmware that tells its id
const SPIN_SINCE = '0.7.0';   // the first firmware that spins

const knownVersion = (v) => /^\d+\.\d+\.\d+$/.test(String(v));

/** Whether the cube running `version` tells which cube it is (`id`). */
function tellsId(version) {
  return knownVersion(version) && !newer(ID_SINCE, version);
}

/** Whether the cube running `version` knows `spin`. */
function spins(version) {
  return knownVersion(version) && !newer(SPIN_SINCE, version);
}

/** A state as the cube running `version` (from its answer to hello) can show it. */
function forFirmware(state, version) {
  const knows = knownVersion(version) && !newer(ERROR_SINCE, version);
  return state === 'error' && !knows ? 'waiting' : state;
}

/** The line that puts a display (GET /api/state) on the cube's matrix. */
function showLine(display, version) {
  const bands = ((display && display.bands) || []).filter((s) => STATES.includes(s)).slice(0, MAX_BANDS);
  return `show ${(bands.length ? bands : ['idle']).map((s) => forFirmware(s, version)).join(' ')}\n`;
}

/** The line for the board's own LED, which shows one state: the one the hub picked. */
function ledLine(display, version) {
  return `led ${display && STATES.includes(display.global) ? forFirmware(display.global, version) : 'idle'}\n`;
}

/** The app is leaving: the cube shows its white dot. Firmware before 0.3.0 ignores it. */
const BYE = 'bye\n';

/** Everything the cube shows for a display, in one write: the matrix, then the LED. */
function displayLines(display, version) {
  return showLine(display, version) + ledLine(display, version);
}

function soundLine(sound) {
  return sound === 'chime' || sound === 'ding' ? `sound ${sound}\n` : null;
}

function parseHello(line) {
  const m = /^tm-one (\d+) (\S+)$/.exec(String(line).trim());
  return m ? { protocol: Number(m[1]), version: m[2] } : null;
}

/** The cube's id from its answer to `id`: the 12 hex digits of its chip's address, or null. */
function parseId(line) {
  const m = /^id ([0-9a-f]{12})$/.exec(String(line).trim());
  return m ? m[1] : null;
}

/** macOS: /dev/tty.* waits for a carrier signal before opening; /dev/cu.* is the one for outgoing use. */
function devicePath(p, platform = process.platform) {
  return platform === 'darwin' ? String(p).replace(/^\/dev\/tty\./, '/dev/cu.') : p;
}

function openPort(path) {
  const { SerialPort } = require('serialport');
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
    port.open((err) => (err ? reject(err) : resolve(port)));
  });
}

class Link {
  /**
   * onStatus({ state: 'off' | 'connecting' | 'ready' | 'no-firmware' | 'incompatible' | 'error', version?, protocol?, id?, update?, message? })
   * id: which cube it is, from firmware ID_SINCE (parseId); absent for older firmware.
   * incompatible: the firmware speaks another protocol; update says which side is behind, 'app' or 'firmware'.
   * open(path) → a port: write(text, cb), close(), and 'data', 'error', 'close' events.
   * log(line): what is worth knowing when the cube shows its white dot unasked. A keepalive that
   * comes late (the cube gives up after 30 s), and what the cube says out of turn, such as the
   * ROM's boot lines after it restarted on its own.
   */
  constructor({ open = openPort, onStatus = () => {}, log = () => {}, keepalive = 5000, helloTimeout = 2500, pairTimeout = 2000, idTimeout = 1500 } = {}) {
    this.open = open;
    this.onStatus = onStatus;
    this.log = log;
    this.keepalive = keepalive;
    this.helloTimeout = helloTimeout;
    this.pairTimeout = pairTimeout;
    this.idTimeout = idTimeout;
    this.pairing = null;  // a pair line waiting for its answer
    this.identifying = null;  // the answer to hello, while waiting for the one to id
    this.port = null;
    this.path = null;
    this.attempt = null;
    this.timers = [];
    this.display = null;   // what the hub wants shown
    this.override = null;  // the window's test light, shown instead (preview)
    this.spinning = null;  // 'slow' | 'fast': a session being dragged in the window, over both (spin)
    this.status = { state: 'off' };
  }

  get ready() { return this.status.state === 'ready'; }

  /** Opens the port and checks that a TM-ONE answers. `open`: another way to reach it (Bluetooth). */
  async attach(path, open = null) {
    if (this.port && this.path === path) return;
    this.detach();
    const attempt = {};
    this.attempt = attempt;
    this.path = path;
    this.set({ state: 'connecting' });
    let port;
    try {
      port = await (open ? open(path) : this.open(devicePath(path)));
    } catch (e) {
      if (this.attempt === attempt) this.set({ state: 'error', message: e.message });
      return;
    }
    if (this.attempt !== attempt) { try { port.close(); } catch { /* already closed */ } return; }
    this.port = port;

    let buffer = '';
    port.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        this.receive(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
      }
      if (buffer.length > 1024) buffer = '';
    });
    port.on('error', (e) => { if (this.port === port) this.fail(e); });
    port.on('close', () => { if (this.port === port) { this.release(); this.set({ state: 'off' }); } });

    this.write('hello\n');
    // The board may still be starting: ask once more before giving up.
    const answered = () => this.ready || this.identifying;
    this.later(() => { if (this.port === port && !answered()) this.write('hello\n'); }, this.helloTimeout / 2);
    this.later(() => {
      if (this.port === port && !answered()) { this.release(); this.set({ state: 'no-firmware' }); }
    }, this.helloTimeout);
  }

  receive(line) {
    if (String(line).trim() === 'paired' && this.pairing) { this.pairing(true); return; }
    if (this.identifying) {
      const id = parseId(line);
      if (id) this.start(this.identifying, id);
      return;
    }
    const hello = parseHello(line);
    if (!hello && this.ready && String(line).trim()) this.log(`cube said: ${String(line).trim().slice(0, 120)}`);
    if (!hello || this.ready || !this.port) return;
    if (hello.protocol !== PROTOCOL) {
      // Its lines would mean something else: let go of the board, so it can be flashed.
      this.release();
      this.set({
        state: 'incompatible', version: hello.version, protocol: hello.protocol,
        update: hello.protocol > PROTOCOL ? 'app' : 'firmware',
        message: `protocol ${hello.protocol}, this app speaks ${PROTOCOL}`,
      });
      return;
    }
    if (!tellsId(hello.version)) { this.start(hello, null); return; }
    // Which cube is it? Ready once it says, or without an id if it doesn't.
    this.identifying = hello;
    const port = this.port;
    this.write('id\n');
    this.later(() => { if (this.port === port && this.identifying === hello) this.start(hello, null); }, this.idTimeout);
  }

  /** The cube answered: ready, the display sent at once, then again every few seconds. */
  start(hello, id) {
    this.identifying = null;
    this.set({ state: 'ready', version: hello.version, protocol: hello.protocol, ...(id ? { id } : {}) });
    this.write(this.line());
    let sent = Date.now();
    this.timers.push(setInterval(() => {
      const now = Date.now();
      if (now - sent > 3 * this.keepalive) this.log(`cube keepalive late: ${Math.round((now - sent) / 1000)} s since the last one`);
      sent = now;
      this.write(this.line());
    }, this.keepalive));
  }

  show(display) {
    const before = this.line();
    this.display = display;
    if (this.ready && !this.override && this.line() !== before) this.write(this.line());
  }

  /** Shows this state instead of the display, until preview(null). Kept until the cube answers. */
  preview(state) {
    const next = STATES.includes(state) ? state : null;
    if (next === this.override) return;
    this.override = next;
    if (this.ready) this.write(this.line());
  }

  /** A light circling on the cube, 'slow' or 'fast'; null gives the display back. Older firmware keeps it. */
  spin(speed) {
    const before = this.line();
    this.spinning = speed;
    if (this.ready && this.line() !== before) this.write(this.line());
  }

  /** What the cube should show now, as its firmware can show it. */
  line() {
    if (this.spinning && spins(this.status.version)) return `spin ${this.spinning}\n`;
    const shown = this.override ? { bands: [this.override], global: this.override } : this.display;
    return displayLines(shown, this.status.version);
  }

  sound(name) {
    const line = soundLine(name);
    if (line && this.ready) this.write(line);
  }

  /**
   * Gives the cube the secret that lets this app drive it over Bluetooth (over USB only).
   * Resolves true once it says "paired", false when it doesn't: a firmware without Bluetooth.
   */
  pair(secret) {
    if (!this.ready || !/^[0-9a-f]{32}$/.test(String(secret))) return Promise.resolve(false);
    if (this.pairing) this.pairing(false);
    return new Promise((resolve) => {
      const port = this.port;
      const timer = setTimeout(() => finish(false), this.pairTimeout);
      const finish = (ok) => {
        clearTimeout(timer);
        if (this.pairing === finish) this.pairing = null;
        resolve(ok && this.port === port);
      };
      this.pairing = finish;
      this.write(`pair ${secret}\n`);
    });
  }

  /**
   * Says goodbye, then lets go of the port (the app is quitting): idle first, so that firmware
   * before 0.3.0, which ignores bye, goes dark at once; then bye, which brings the white dot back.
   */
  close() {
    return new Promise((resolve) => {
      const port = this.port;
      if (!port || !this.ready) { this.detach(); return resolve(); }
      // Stop the keepalive first: it must not resend the last state after the goodbye.
      for (const t of this.timers) clearTimeout(t);
      this.timers = [];
      this.display = null;
      this.override = null;
      const done = () => { this.detach(); resolve(); };
      const timer = setTimeout(done, 500);
      port.write(displayLines(null) + BYE, () => {
        const finish = () => { clearTimeout(timer); done(); };
        if (typeof port.drain === 'function') port.drain(finish); else finish();
      });
    });
  }

  detach() {
    this.attempt = null;
    this.path = null;
    this.release();
    if (this.status.state !== 'off') this.set({ state: 'off' });
  }

  // ---------------------------------------------------------------- internals
  set(status) { this.status = status; this.onStatus(status); }

  later(fn, ms) { this.timers.push(setTimeout(fn, ms)); }

  write(text) {
    const port = this.port;
    if (!port) return;
    try { port.write(text, (e) => { if (e && this.port === port) this.fail(e); }); } catch (e) { this.fail(e); }
  }

  fail(e) {
    this.release();
    this.set({ state: 'error', message: e.message });
  }

  release() {
    for (const t of this.timers) clearTimeout(t);  // clearTimeout clears intervals too
    this.timers = [];
    this.identifying = null;
    if (this.pairing) this.pairing(false);
    const port = this.port;
    this.port = null;
    if (port) { try { port.close(); } catch { /* already closed */ } }
  }
}

module.exports = { Link, PROTOCOL, ERROR_SINCE, ID_SINCE, SPIN_SINCE, BYE, showLine, ledLine, displayLines, forFirmware, tellsId, soundLine, parseHello, parseId, devicePath };
