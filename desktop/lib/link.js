'use strict';
/**
 * Talks to the cube (PROTOCOL.md, "USB serial"). One text line per message.
 *
 *   app → cube   hello | show <state> [<state>…] | led <state> | sound chime|ding | bye
 *                pair <secret>                 (USB only: the cube may then be driven over Bluetooth)
 *   cube → app   tm-one <protocol> <version>   (answer to hello) | paired (answer to pair)
 *
 * Over USB serial by default. Over Bluetooth, bluetooth.js hands over a connection that behaves
 * like the serial port, already authenticated: the same lines go over it.
 *
 * The answer to hello tells a TM-ONE apart from any other ESP32 board: without it, the port
 * is released for other tools (Arduino, esptool). The display is sent again every 5 s. On quitting,
 * the app says bye: the cube shows its white dot at once. Without bye (a crash, the computer
 * asleep), it does so after 30 s without news.
 * During the setup, preview() lights the cube on its own, over whatever the agents are doing.
 */
const PROTOCOL = 1;  // the lines of PROTOCOL.md, "USB serial", that this app speaks
const STATES = ['idle', 'thinking', 'waiting', 'done'];
const MAX_BANDS = 4;

/** The line that puts a display (GET /api/state) on the cube's matrix. */
function showLine(display) {
  const bands = ((display && display.bands) || []).filter((s) => STATES.includes(s)).slice(0, MAX_BANDS);
  return `show ${(bands.length ? bands : ['idle']).join(' ')}\n`;
}

/** The line for the board's own LED, which shows one state: the one the hub picked. */
function ledLine(display) {
  return `led ${display && STATES.includes(display.global) ? display.global : 'idle'}\n`;
}

/** The app is leaving: the cube shows its white dot. Firmware before 0.3.0 ignores it. */
const BYE = 'bye\n';

/** Everything the cube shows for a display, in one write: the matrix, then the LED. */
function displayLines(display) {
  return showLine(display) + ledLine(display);
}

function soundLine(sound) {
  return sound === 'chime' || sound === 'ding' ? `sound ${sound}\n` : null;
}

function parseHello(line) {
  const m = /^tm-one (\d+) (\S+)$/.exec(String(line).trim());
  return m ? { protocol: Number(m[1]), version: m[2] } : null;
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
   * onStatus({ state: 'off' | 'connecting' | 'ready' | 'no-firmware' | 'incompatible' | 'error', version?, protocol?, update?, message? })
   * incompatible: the firmware speaks another protocol; update says which side is behind, 'app' or 'firmware'.
   * open(path) → a port: write(text, cb), close(), and 'data', 'error', 'close' events.
   * log(line): what is worth knowing when the cube shows its white dot unasked. A keepalive that
   * comes late (the cube gives up after 30 s), and what the cube says out of turn, such as the
   * ROM's boot lines after it restarted on its own.
   */
  constructor({ open = openPort, onStatus = () => {}, log = () => {}, keepalive = 5000, helloTimeout = 2500, pairTimeout = 2000 } = {}) {
    this.open = open;
    this.onStatus = onStatus;
    this.log = log;
    this.keepalive = keepalive;
    this.helloTimeout = helloTimeout;
    this.pairTimeout = pairTimeout;
    this.pairing = null;  // a pair line waiting for its answer
    this.port = null;
    this.path = null;
    this.attempt = null;
    this.timers = [];
    this.last = displayLines(null);
    this.override = null;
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
    this.later(() => { if (this.port === port && !this.ready) this.write('hello\n'); }, this.helloTimeout / 2);
    this.later(() => {
      if (this.port === port && !this.ready) { this.release(); this.set({ state: 'no-firmware' }); }
    }, this.helloTimeout);
  }

  receive(line) {
    if (String(line).trim() === 'paired' && this.pairing) { this.pairing(true); return; }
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
    this.set({ state: 'ready', version: hello.version, protocol: hello.protocol });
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
    const line = displayLines(display);
    const changed = line !== this.last;
    this.last = line;
    if (this.ready && changed && !this.override) this.write(line);
  }

  /** Shows this state instead of the display, until preview(null). Kept until the cube answers. */
  preview(state) {
    const line = STATES.includes(state) ? displayLines({ bands: [state], global: state }) : null;
    if (line === this.override) return;
    this.override = line;
    if (this.ready) this.write(this.line());
  }

  /** What the cube should show now. */
  line() { return this.override || this.last; }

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
      this.last = displayLines(null);
      this.override = null;
      const done = () => { this.detach(); resolve(); };
      const timer = setTimeout(done, 500);
      port.write(this.last + BYE, () => {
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
    if (this.pairing) this.pairing(false);
    const port = this.port;
    this.port = null;
    if (port) { try { port.close(); } catch { /* already closed */ } }
  }
}

module.exports = { Link, PROTOCOL, BYE, showLine, ledLine, displayLines, soundLine, parseHello, devicePath };
