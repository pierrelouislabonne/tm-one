'use strict';
/**
 * The cube, wherever it is, and its firmware: USB, Bluetooth, pairing and updates in one place,
 * without Electron, so that it can be tested with a simulated cube.
 *
 *   - Plugged in (usb.js): the link (link.js) talks to it over USB serial, and the search over
 *     Bluetooth stops: USB wins. Each time it answers there, it gets this app's secret (`pair`),
 *     so that it carries on over Bluetooth once unplugged.
 *   - Unplugged, once paired: the radio (bluetooth.js) looks for it and hands the link a
 *     connection. A cube found there that can't be talked to (another protocol, no answer) is
 *     left alone until retry(): otherwise it would be found, then let go, again and again.
 *   - update(): writes the firmware this app carries (firmware.js, flasher.js) onto the cube
 *     plugged in. The link lets go of the port meanwhile, and takes it back once the board has
 *     restarted on its new firmware.
 *
 * `status` is plain data, sent to the window as is (see main.js). Events:
 *   'change'      anything in status
 *   'ready'       the cube answered
 *   'plugged'     (cube) a board was plugged in, after the first check
 *   'unplugged'   (paired) it was unplugged; paired: it carries on over Bluetooth
 *   'offer'       (offer) a newer firmware to write, once per version (firmware.js, offer)
 *   'updated'     (version) a firmware was written
 */
const { EventEmitter } = require('events');
const { Link, devicePath } = require('./link');
const bluetooth = require('./bluetooth');
const usb = require('./usb');
const firmware = require('./firmware');
const flasher = require('./flasher');

class Cube extends EventEmitter {
  /**
   * pairingFile   where the Bluetooth secret is kept (bluetooth.js, loadPairing)
   * bundled       the firmware this app carries (firmware.js, load), or null
   * confirm(cube, bundled) → Promise<boolean>: asked before installing TM-ONE on a board without it
   * log(line)
   * In tests, simulated hardware: makeLink(options), makeRadio(options), watch (usb.js),
   * flash (flasher.js), read (firmware.js), restart (ms before talking to a board just flashed).
   */
  constructor({
    pairingFile, bundled = null, confirm = async () => false, log = () => {},
    makeLink = (o) => new Link(o), makeRadio = (o) => new bluetooth.Radio(o),
    watch = usb.watch, flash = flasher.flash, read = firmware.read, restart = 1500,
  } = {}) {
    super();
    Object.assign(this, { pairingFile, bundled, confirm, log, watch, write: flash, read, restart });
    this.pairing = bluetooth.loadPairing(pairingFile);
    this.held = false;       // Bluetooth stopped on a cube it can't talk to, until retry()
    this.flashing = false;   // writing the firmware: nothing else may touch the port
    this.announced = null;   // the update already offered ('from>to')
    this.timer = null;
    this.watcher = null;
    this.status = {
      cube: null,           // { path, name, named, vendorId, productId } or null (usb.js, describe)
      usbError: null,
      link: { state: 'off' },  // off | connecting | ready | no-firmware | incompatible | error (link.js)
      via: null,            // what the link goes through: 'usb' | 'bluetooth' | null
      paired: this.pairing.paired,  // a cube took this app's secret: it can be reached over Bluetooth
      wireless: null,       // the cube plugged in now: 'paired' | 'unsupported' (no Bluetooth in its firmware) | null
      bluetooth: { state: 'off' },  // the search over Bluetooth (bluetooth.js, Radio)
      firmware: bundled && { version: bundled.version, pin: bundled.pin },
      offer: null,          // what to offer for the cube: install, or update (firmware.js, offer)
      flash: null,          // { state: 'flashing' | 'done' | 'failed', to, progress?, message? }
    };
    this.link = makeLink({ log, onStatus: (s) => this.linked(s) });
    this.radio = makeRadio({
      log,
      onStatus: (s) => {
        log(`bluetooth: ${s.state}${s.refused ? ` (a cube nearby: ${s.refused})` : ''}${s.message ? `: ${s.message}` : ''}`);
        this.status.bluetooth = s;
        this.changed();
      },
      onPort: (port, peripheral) => {
        if (this.status.cube) { port.close(); return; }  // plugged in meanwhile: USB wins
        this.link.detach();  // whatever it showed before (an old error): its "off" must not reach this connection
        this.status.via = 'bluetooth';
        this.link.attach(`bluetooth:${peripheral.id}`, async () => port);
      },
    });
  }

  /** Starts watching USB; a paired cube not plugged in is looked for over Bluetooth. */
  start() {
    this.watcher = this.watch({
      onChange: (cube, before, initial) => this.plugged(cube, before, initial),
      onError: (e) => { this.log(`USB detection unavailable: ${e.message}`); this.status.usbError = e.message; this.changed(); },
    });
  }

  get ready() { return this.link.ready; }

  /** The display the hub worked out (hub/server.js), a sound, or the window's test light (null: the display again). */
  show(display) { this.link.show(display); }
  sound(name) { this.link.sound(name); }
  preview(state) { this.link.preview(state); }

  /** Try Again: the cube plugged in, or every cube nearby, gets a new chance. */
  retry() {
    if (this.status.cube) { this.link.attach(this.status.cube.path); return; }
    this.held = false;
    this.radio.retry();
    this.syncRadio();
  }

  /**
   * Writes the firmware this app carries onto the cube plugged in: an update, or an install on a
   * board without TM-ONE, asked first (confirm). Resolves once written, or failed (status.flash).
   */
  async update() {
    const st = this.status;
    const o = firmware.offer(st, this.bundled);
    const cube = st.cube;
    if (this.flashing || !o || !o.usb || !cube) return;
    if (o.action === 'install' && (!(await this.confirm(cube, this.bundled)) || this.flashing || st.cube !== cube)) return;
    let parts;
    try {
      parts = this.read(this.bundled);
    } catch (e) {
      st.flash = { state: 'failed', to: o.to, message: e.message };
      this.changed();
      return;
    }
    this.flashing = true;
    st.flash = { state: 'flashing', to: o.to, progress: 0 };
    this.changed();
    this.log(`firmware ${o.to}: writing it on ${cube.name}${o.from ? `, over ${o.from}` : ''}`);
    await this.link.close();  // the cube says goodbye, and the port is free
    let shown = 0;
    try {
      await this.write({
        path: devicePath(cube.path), usb: cube, parts, log: this.log,
        onProgress: (p) => {
          if (p - shown < 0.02 && p < 1) return;
          shown = p;
          st.flash = { state: 'flashing', to: o.to, progress: p };
          this.changed();
        },
      });
      st.flash = { state: 'done', to: o.to };
      this.log(`firmware ${o.to}: written`);
      this.emit('updated', o.to);
    } catch (e) {
      st.flash = { state: 'failed', to: o.to, message: e.message };
      this.log(`firmware ${o.to}: failed: ${e.message}`);
    } finally {
      this.flashing = false;
      this.changed();
    }
    // The board restarts on its new firmware: talk to it again once it is up.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.flashing || !st.cube) return;
      st.via = 'usb';
      this.link.attach(st.cube.path);
    }, this.restart);
  }

  /** Says goodbye (bye): the cube shows its white dot at once. Before quitting or uninstalling. */
  close() {
    clearTimeout(this.timer);
    return this.link.close();
  }

  /** The app is quitting, after close(): lets go of USB and, for good, of Bluetooth (bluetooth.js, shutdown). */
  shutdown() {
    clearTimeout(this.timer);
    if (this.watcher) this.watcher.stop();
    this.radio.shutdown();
  }

  // ---------------------------------------------------------------- internals
  changed() {
    const st = this.status;
    st.offer = this.flashing ? null : firmware.offer(st, this.bundled);
    const o = st.offer;
    if (o && o.action === 'update' && this.announced !== `${o.from}>${o.to}`) {
      this.announced = `${o.from}>${o.to}`;
      this.log(`cube firmware ${o.from}: ${o.to} available`);
      this.emit('offer', o);
    }
    this.emit('change');
  }

  /** The link's status (link.js). */
  linked(s) {
    const st = this.status;
    this.log(`cube link${st.via ? ` (${st.via})` : ''}: ${s.state}${s.version ? `, firmware ${s.version}` : ''}${s.message ? `: ${s.message}` : ''}`);
    st.link = s;
    if (st.via === 'bluetooth') {
      if (s.state === 'off' || s.state === 'error') st.via = null;  // the search starts again (bluetooth.js)
      if (s.state === 'incompatible' || s.state === 'no-firmware') { this.held = true; this.radio.stop(); }
    }
    if (s.state === 'ready' && st.flash && st.flash.state !== 'flashing') st.flash = null;
    this.changed();
    if (s.state !== 'ready') return;
    this.emit('ready');
    if (st.via === 'usb') this.pairOverUsb();
  }

  /** A board plugged in, unplugged, or moved to another port (usb.js, watch). */
  plugged(cube, before, initial) {
    const st = this.status;
    this.log(cube ? `board plugged in: ${cube.name} (USB ${cube.vendorId}:${cube.productId})` : 'board unplugged');
    // Writing the firmware: the board may come and go as it restarts. update() takes it back.
    if (this.flashing) { st.cube = cube; this.changed(); return; }
    if (st.flash && st.flash.state === 'failed') st.flash = null;
    Object.assign(st, { cube, usbError: null, wireless: null });
    this.held = false;
    if (cube) {
      this.radio.stop();
      st.via = 'usb';
      this.link.attach(cube.path);
    } else {
      if (st.via === 'usb') { st.via = null; this.link.detach(); }
      this.syncRadio();  // a paired cube carries on over Bluetooth
    }
    this.changed();
    if (initial) return;
    if (cube) this.emit('plugged', cube);
    else if (before) this.emit('unplugged', this.pairing.paired);
  }

  /** Over Bluetooth while a paired cube isn't plugged in; never while it is. */
  syncRadio() {
    if (this.pairing.paired && !this.status.cube && !this.held) this.radio.start(this.pairing.secret); else this.radio.stop();
  }

  /**
   * Every time the cube answers over USB: gives it this app's secret, so that it can be reached over
   * Bluetooth once unplugged. The same secret again changes nothing on the cube.
   */
  async pairOverUsb() {
    if (!this.pairing.secret) this.pairing = bluetooth.savePairing(this.pairingFile, { secret: bluetooth.newSecret(), paired: false });
    const ok = await this.link.pair(this.pairing.secret);
    const st = this.status;
    if (st.via !== 'usb' || !this.link.ready) return;  // unplugged meanwhile
    st.wireless = ok ? 'paired' : 'unsupported';
    this.log(ok ? 'cube paired: it carries on over Bluetooth once unplugged' : 'cube not paired: its firmware has no Bluetooth');
    if (ok && !this.pairing.paired) this.pairing = bluetooth.savePairing(this.pairingFile, { ...this.pairing, paired: true });
    st.paired = this.pairing.paired;
    // macOS asks for Bluetooth access now, while the cube is in front of the user, rather than once unplugged.
    if (ok) this.radio.prepare();
    this.changed();
  }
}

module.exports = { Cube };
