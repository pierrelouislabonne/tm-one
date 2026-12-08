'use strict';
/**
 * The cubes, wherever they are, and their firmware: USB, Bluetooth, pairing, updates, and which
 * display goes to which cube, in one place, without Electron, so that it can be tested with
 * simulated cubes.
 *
 *   - The registry (cubes.json, in the app's data folder): every cube this app knows, by id, with
 *     its name, its finish and whether this computer chimes for it; and the secret that lets this
 *     app drive them over Bluetooth, one for all of them. A cube joins it the first time it answers.
 *     Firmware before 0.6.0 doesn't say which cube it is (link.js, ID_SINCE): such a cube is the
 *     "legacy" one, and only one of them can be used at a time; another is offered the update.
 *     The cube paired with this app up to 0.10 (cube.json) joins the same way, once it answers:
 *     meanwhile it is only looked for over Bluetooth (registry.legacy), and the window shows no cube.
 *   - Plugged in (usb.js): one link (link.js) per board, over USB serial. Every time a cube answers
 *     there, it gets this app's secret (`pair`), so that it carries on over Bluetooth once unplugged.
 *   - Unplugged, once paired: the radio (bluetooth.js) looks for the cubes it doesn't reach yet, and
 *     hands over one connection per cube. A cube reached both ways: USB wins.
 *   - show(display): each cube gets its own part of the hub's display (display.cubes, src/state.js).
 *   - update(target): writes the firmware this app carries onto a cube or a board plugged in. Its
 *     link lets go of the port meanwhile, and takes it back once the board has restarted.
 *
 * `status` is plain data, sent to the window as is (see main.js):
 *   cubes      the registry's cubes, in order, each with how it is reached now (see cubeStatus)
 *   boards     what is plugged in (or in reach) but isn't a cube it can drive: a board not answering
 *              yet, one without the TM-ONE firmware, another protocol, a second cube without an id
 *   bluetooth  the radio (bluetooth.js) · usbError · firmware (the one this app carries)
 *   newcomer   the cube that joined last, until it is named (configure)
 * Events:
 *   'change'     anything in status
 *   'registry'   (ids) cubes joined, were forgotten or got their id: the hub must know them
 *   'renamed'    ({ from, to }) a legacy cube told its id, after its update
 *   'ready'      (id) a cube answered
 *   'added'      (id) a cube answered for the first time
 *   'plugged'    (board) a board was plugged in, after the first check
 *   'unplugged'  ({ id, name, paired }) a cube was unplugged; paired: it carries on over Bluetooth
 *   'offer'      (offer, name) a newer firmware to write on a cube, once per version
 *   'updated'    (version, name) a firmware was written
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Link, devicePath } = require('./link');
const bluetooth = require('./bluetooth');
const usb = require('./usb');
const firmware = require('./firmware');
const flasher = require('./flasher');

const LEGACY = 'legacy';  // the cube whose firmware doesn't tell its id
const FINISHES = ['graphite', 'chalk', 'signal'];
const NAME_LENGTH = 24;
const CUBE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;  // the same as src/state.js

// ---------------------------------------------------------------- the registry
/** A cube as saved, or null when it isn't one. */
function entryOf(c) {
  if (!c || !CUBE_ID.test(c.id)) return null;
  const name = typeof c.name === 'string' && c.name.trim() ? c.name.trim().slice(0, NAME_LENGTH) : 'Cube';
  return {
    id: c.id, name,
    finish: FINISHES.includes(c.finish) ? c.finish : FINISHES[0],
    sound: c.sound === true, named: c.named === true, paired: c.paired === true, seen: c.seen === true,
  };
}

/**
 * The registry, from cubes.json; on the first run of this version, from the pairing of a single
 * cube (cube.json, up to 0.10): its secret, and `legacy`, the cube it was given to, to look for
 * until it answers. Only cubes that answered are listed: a legacy cube listed but never seen (as
 * an early 0.11 build listed it) goes back to being looked for.
 */
function loadRegistry(file, pairingFile = null) {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run, or before 0.11 */ }
  if (!saved && pairingFile) {
    const old = bluetooth.loadPairing(pairingFile);
    return { secret: old.secret, cubes: [], legacy: old.paired };
  }
  const secret = saved && typeof saved.secret === 'string' && /^[0-9a-f]{32}$/.test(saved.secret) ? saved.secret : null;
  let legacy = Boolean(saved && saved.legacy === true);
  const cubes = [];
  for (const c of (saved && Array.isArray(saved.cubes) ? saved.cubes : [])) {
    const e = entryOf(c);
    if (!e || cubes.some((x) => x.id === e.id)) continue;
    if (e.id === LEGACY && !e.seen) { legacy = legacy || e.paired; continue; }
    cubes.push(e);
  }
  return { secret, cubes, legacy: legacy && Boolean(secret) };
}

/** Writes the registry, readable by this user only (it holds the secret). Kept for this run if it fails. */
function saveRegistry(file, registry) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
  } catch { /* kept for this run only */ }
}

// ---------------------------------------------------------------- the fleet
class Fleet extends EventEmitter {
  /**
   * registryFile  cubes.json · pairingFile  cube.json, read once when there is no registry yet
   * bundled       the firmware this app carries (firmware.js, load), or null
   * confirm(board, bundled) → Promise<boolean>: asked before installing TM-ONE on a board without it
   * log(line)
   * In tests, simulated hardware: makeLink(options), makeRadio(options), watch (usb.js),
   * flash (flasher.js), read (firmware.js), restart (ms before talking to a board just flashed).
   */
  constructor({
    registryFile, pairingFile = null, bundled = null, confirm = async () => false, log = () => {},
    makeLink = (o) => new Link(o), makeRadio = (o) => new bluetooth.Radio(o),
    watch = usb.watch, flash = flasher.flash, read = firmware.read, restart = 1500,
  } = {}) {
    super();
    Object.assign(this, { registryFile, bundled, confirm, log, makeLink, watch, write: flash, read, restart });
    this.registry = loadRegistry(registryFile, pairingFile);
    if (!fs.existsSync(registryFile) && (this.registry.secret || this.registry.cubes.length)) saveRegistry(registryFile, this.registry);
    this.devices = new Map();      // key ('usb:<path>' | 'bluetooth:<peripheral>') → device
    this.peripherals = new Map();  // cube id → its peripheral id, once reached over Bluetooth
    this.held = new Set();         // peripherals that answered but can't be talked to, until retry()
    this.forgotten = new Set();    // cubes forgotten in this run: not reached over Bluetooth again
    this.boards = [];              // the boards plugged in (usb.js)
    this.display = null;
    this.previews = new Map();     // cube id → the state the window shows on it instead of its display
    this.spinning = null;          // { fast: cube id | null } while the window drags a session
    this.announced = new Set();    // the updates already offered ('<cube>:<from>><to>')
    this.flashing = false;         // writing a firmware: nothing else may touch that port
    this.newcomer = null;
    this.usbError = null;
    this.bluetooth = { state: 'off' };
    this.watcher = null;
    this.radio = makeRadio({
      log,
      onStatus: (s) => {
        log(`bluetooth: ${s.state}${s.refused ? ` (a cube nearby: ${s.refused})` : ''}${s.message ? `: ${s.message}` : ''}`);
        this.bluetooth = s;
        this.changed();
      },
      onPort: (port, peripheral) => this.reachedOverAir(port, peripheral),
    });
    this.status = this.compute();
  }

  /** Starts watching USB; the paired cubes not plugged in are looked for over Bluetooth. */
  start() {
    this.watcher = this.watch({
      onChange: (boards, before, initial) => this.plugged(boards, initial),
      onError: (e) => { this.log(`USB detection unavailable: ${e.message}`); this.usbError = e.message; this.changed(); },
    });
    this.syncRadio();
  }

  /** A cube answers, anywhere. */
  get ready() { return [...this.devices.values()].some((d) => d.id && !d.conflict && d.link.ready); }

  get ids() { return this.registry.cubes.map((c) => c.id); }

  // ---------------------------------------------------------------- what the cubes show
  /** The hub's display (hub/server.js): each cube gets the part for it. */
  show(display) {
    this.display = display;
    for (const d of this.devices.values()) if (d.id && !d.conflict) d.link.show(this.displayFor(d.id));
  }

  /** A sound on one cube. */
  sound(id, name) {
    const d = this.deviceOf(id);
    if (d) d.link.sound(name);
  }

  /** Shows `state` on one cube instead of its display; null gives it back. With no id: every cube. */
  preview(id, state) {
    const ids = id ? [id] : [...new Set([...this.previews.keys(), ...this.ids])];
    for (const x of ids) {
      if (state) this.previews.set(x, state); else this.previews.delete(x);
      const d = this.deviceOf(x);
      if (d) d.link.preview(state || null);
    }
  }

  /** A light circles on every cube, faster on `fast`: a session is being dragged. on false stops it. */
  spin(on, fast = null) {
    this.spinning = on ? { fast } : null;
    for (const d of this.devices.values()) if (d.id && !d.conflict) d.link.spin(this.spinFor(d.id));
  }

  spinFor(id) {
    if (!this.spinning) return null;
    return this.spinning.fast === id ? 'fast' : 'slow';
  }

  // ---------------------------------------------------------------- the registry, from the window
  /** Names a cube, picks its finish, or switches its chime on this computer: { name, finish, sound }. */
  configure(id, patch = {}) {
    const entry = this.entry(id);
    if (!entry) return false;
    if (typeof patch.name === 'string' && patch.name.trim()) {
      entry.name = patch.name.trim().slice(0, NAME_LENGTH);
      entry.named = true;
    }
    if (FINISHES.includes(patch.finish)) entry.finish = patch.finish;
    if (typeof patch.sound === 'boolean') entry.sound = patch.sound;
    if (patch.named === true) entry.named = true;
    if (entry.named && this.newcomer === id) this.newcomer = null;
    this.save();
    this.changed();
    return true;
  }

  /**
   * Forgets a cube: it leaves the registry and isn't looked for again. Not while it is plugged in:
   * it would join again at once. Says bye to it over Bluetooth, so that it shows its white dot.
   */
  async forget(id) {
    const entry = this.entry(id);
    if (!entry || this.reached(id, 'usb')) return false;
    this.registry.cubes = this.registry.cubes.filter((c) => c !== entry);
    this.forgotten.add(id);
    if (this.newcomer === id) this.newcomer = null;
    this.previews.delete(id);
    this.log(`cube ${id} (${entry.name}) forgotten`);
    this.save();
    const gone = [...this.devices.values()].filter((d) => d.id === id);
    for (const d of gone) this.devices.delete(d.key);
    await Promise.all(gone.map((d) => d.link.close()));
    this.emit('registry', this.ids);
    this.syncRadio();
    this.changed();
    return true;
  }

  // ---------------------------------------------------------------- the connection
  /** Try Again: one cube or board plugged in, or every cube nearby, gets a new chance. */
  retry(target = null) {
    const d = target && (this.devices.get(target) || this.deviceOf(target, 'usb'));
    if (d && d.via === 'usb') { d.link.detach(); d.link.attach(d.board.path); return; }
    for (const x of [...this.devices.values()]) {
      if (x.via === 'bluetooth' && !x.link.ready) { this.devices.delete(x.key); x.link.detach(); }
    }
    this.held.clear();
    this.radio.retry();
    this.syncRadio();
    this.changed();
  }

  /**
   * Writes the firmware this app carries onto a cube (its id) or a board (its key) plugged in: an
   * update, or an install on a board without TM-ONE, asked first (confirm). Resolves once written,
   * or failed (its status' flash).
   */
  async update(target) {
    const d = this.devices.get(target) || this.deviceOf(target, 'usb');
    if (!d || d.via !== 'usb' || this.flashing) return;
    const o = this.offerFor(d);
    const board = d.board;
    if (!o || !o.usb) return;
    if (o.action === 'install' && (!(await this.confirm(board, this.bundled)) || this.flashing || this.devices.get(d.key) !== d)) return;
    let parts;
    try {
      parts = this.read(this.bundled);
    } catch (e) {
      d.flash = { state: 'failed', to: o.to, message: e.message };
      this.changed();
      return;
    }
    const name = this.nameOf(d);
    this.flashing = true;
    d.flashing = true;
    d.previous = d.id;
    d.flash = { state: 'flashing', to: o.to, progress: 0 };
    this.changed();
    this.log(`firmware ${o.to}: writing it on ${board.name}${o.from ? `, over ${o.from}` : ''}`);
    await d.link.close();  // the cube says goodbye, and the port is free
    let shown = 0;
    try {
      await this.write({
        path: devicePath(board.path), usb: board, parts, log: this.log,
        onProgress: (p) => {
          if (p - shown < 0.02 && p < 1) return;
          shown = p;
          d.flash = { state: 'flashing', to: o.to, progress: p };
          this.changed();
        },
      });
      d.flash = { state: 'done', to: o.to };
      this.log(`firmware ${o.to}: written`);
      this.emit('updated', o.to, name);
    } catch (e) {
      d.flash = { state: 'failed', to: o.to, message: e.message };
      this.log(`firmware ${o.to}: failed: ${e.message}`);
    } finally {
      this.flashing = false;
      d.flashing = false;
      this.changed();
    }
    // The board restarts on its new firmware: talk to it again once it is up.
    clearTimeout(d.timer);
    d.timer = setTimeout(() => {
      if (this.flashing) return;
      if (this.devices.get(d.key) === d && this.boards.some((b) => b.path === board.path)) d.link.attach(board.path);
      this.syncBoards(false);
    }, this.restart);
  }

  /** Says goodbye (bye) to every cube: each shows its white dot at once. Before quitting or uninstalling. */
  close() {
    for (const d of this.devices.values()) clearTimeout(d.timer);
    return Promise.all([...this.devices.values()].map((d) => d.link.close()));
  }

  /** The app is quitting, after close(): lets go of USB and, for good, of Bluetooth (bluetooth.js, shutdown). */
  shutdown() {
    for (const d of this.devices.values()) clearTimeout(d.timer);
    if (this.watcher) this.watcher.stop();
    this.radio.shutdown();
  }

  // ---------------------------------------------------------------- internals
  entry(id) { return this.registry.cubes.find((c) => c.id === id) || null; }

  save() { saveRegistry(this.registryFile, this.registry); }

  nameOf(d) { const e = d.id && !d.conflict && this.entry(d.id); return e ? e.name : (d.board ? d.board.name : 'the cube'); }

  /** The first free name: Cube, Cube 2, Cube 3… */
  defaultName() {
    const taken = new Set(this.registry.cubes.map((c) => c.name));
    if (!taken.has('Cube')) return 'Cube';
    let n = 2;
    while (taken.has(`Cube ${n}`)) n += 1;
    return `Cube ${n}`;
  }

  /** The device that reaches a cube: over USB first; `via` only that way. */
  deviceOf(id, via = null) {
    let best = null;
    for (const d of this.devices.values()) {
      if (d.id !== id || d.conflict || (via && d.via !== via)) continue;
      if (!best || (d.via === 'usb' && best.via !== 'usb')) best = d;
    }
    return best;
  }

  /** Whether this app talks to the cube (or is writing its firmware), any way or `via` one. */
  reached(id, via = null) {
    const d = this.deviceOf(id, via);
    return Boolean(d) && (d.link.ready || d.flashing);
  }

  displayFor(id) {
    const c = this.display && (this.display.cubes || []).find((x) => x.id === id);
    return c ? { bands: c.bands, global: c.global } : { bands: ['idle'], global: 'idle' };
  }

  offerFor(d) {
    return d.flashing ? null : firmware.offer({ link: d.state, via: d.via, board: d.board, needsId: d.conflict }, this.bundled);
  }

  device({ key, via, board = null, peripheral = null }) {
    const d = {
      key, via, board, peripheral, id: null, conflict: false, state: { state: 'off' },
      wireless: null, flash: null, flashing: false, previous: null, timer: null, link: null,
    };
    d.link = this.makeLink({ log: this.log, onStatus: (s) => this.linked(d, s) });
    this.devices.set(key, d);
    return d;
  }

  /** The boards plugged in now (usb.js, watch). */
  plugged(boards, initial) {
    this.usbError = null;
    this.boards = boards;
    // Writing a firmware: the board may come and go as it restarts. update() looks again once done.
    if (this.flashing) { this.changed(); return; }
    this.syncBoards(initial);
  }

  /** One device per board plugged in: new ones get a link, the ones gone let go. */
  syncBoards(initial) {
    const paths = new Set(this.boards.map((b) => b.path));
    for (const d of [...this.devices.values()]) {
      if (d.via !== 'usb' || paths.has(d.board.path)) continue;
      const entry = d.id && !d.conflict ? this.entry(d.id) : null;
      clearTimeout(d.timer);
      this.devices.delete(d.key);
      d.link.detach();
      this.log(`board unplugged: ${d.board.name}`);
      if (entry && !initial) this.emit('unplugged', { id: entry.id, name: entry.name, paired: entry.paired });
    }
    for (const b of this.boards) {
      const key = `usb:${b.path}`;
      if (this.devices.has(key)) continue;
      this.log(`board plugged in: ${b.name} (USB ${b.vendorId}:${b.productId})`);
      const d = this.device({ key, via: 'usb', board: b });
      d.link.attach(b.path);
      if (!initial) this.emit('plugged', b);
    }
    this.syncRadio();
    this.changed();
  }

  /** A connection the radio proved (bluetooth.js): a link over it, unless USB has that cube already. */
  reachedOverAir(port, peripheral) {
    const pid = peripheral.id;
    const owner = [...this.peripherals].find(([, p]) => p === pid);
    if (owner && (this.reached(owner[0], 'usb') || this.forgotten.has(owner[0]))) { port.close(); return; }
    const key = `bluetooth:${pid}`;
    const old = this.devices.get(key);
    if (old) { this.devices.delete(key); old.link.detach(); }
    const d = this.device({ key, via: 'bluetooth', peripheral: pid });
    d.link.attach(key, async () => port);
  }

  /** A device's link status (link.js). */
  linked(d, s) {
    if (this.devices.get(d.key) !== d) return;  // let go of already
    this.log(`cube link (${d.via}${d.board ? ` ${d.board.name}` : ''}): ${s.state}${s.version ? `, firmware ${s.version}` : ''}${s.id ? `, id ${s.id}` : ''}${s.message ? `: ${s.message}` : ''}`);
    d.state = s;
    if (s.state === 'ready') { this.identified(d, s.id || LEGACY); return; }
    if (d.via === 'bluetooth') {
      // Lost: the radio looks again. Can't be talked to: left alone until Try Again.
      if (s.state === 'off' || s.state === 'error') this.devices.delete(d.key);
      if (s.state === 'incompatible' || s.state === 'no-firmware') { this.held.add(d.peripheral); d.id = null; }
    }
    this.syncRadio();
    this.changed();
  }

  /** A device answered: which cube it is, and the cube gets its display. */
  identified(d, id) {
    for (const other of [...this.devices.values()]) {
      if (other === d || other.id !== id || other.conflict || !(other.link.ready || other.flashing)) continue;
      if (id === LEGACY && d.via === 'usb' && other.via === 'usb') {
        // Two cubes that can't say which one they are: the second waits for its update.
        d.id = id;
        d.conflict = true;
        this.log(`a second cube without an id on ${d.board.name}: it needs firmware 0.6.0 or later`);
        this.changed();
        return;
      }
      if (d.via === 'bluetooth' || other.via === 'usb') {
        // Reached otherwise already (USB wins): let go of this connection, without bye.
        if (d.peripheral) this.peripherals.set(id, d.peripheral);
        this.devices.delete(d.key);
        d.link.detach();
        this.syncRadio();
        this.changed();
        return;
      }
      // This one is USB, the other Bluetooth: USB wins.
      this.devices.delete(other.key);
      other.link.detach();
    }
    if (d.via === 'bluetooth') {
      this.peripherals.set(id, d.peripheral);
      if (this.forgotten.has(id)) { this.devices.delete(d.key); d.link.close(); this.syncRadio(); return; }
    } else {
      this.forgotten.delete(id);
    }
    d.id = id;
    d.conflict = false;
    if (d.previous === LEGACY && id !== LEGACY) this.migrate(LEGACY, id);
    d.previous = null;
    if (d.flash && d.flash.state !== 'flashing') d.flash = null;
    // The cube paired before 0.11 answers: an old firmware (no id), or a proof of the old secret over
    // Bluetooth. It joins as the cube the user already had, nothing new to name.
    const known = this.registry.legacy && (id === LEGACY || d.via === 'bluetooth');
    if (known) this.registry.legacy = false;
    if (!this.entry(id)) {
      const entry = entryOf({ id, name: this.defaultName(), seen: true, named: known, paired: known });
      this.registry.cubes.push(entry);
      if (!known) this.newcomer = id;
      this.save();
      this.log(`cube ${id} joins as “${entry.name}”${known ? ', the one paired before' : ''}`);
      this.emit('registry', this.ids);
      this.emit('added', id);
    } else if (!this.entry(id).seen || known) {
      this.entry(id).seen = true;
      this.save();
    }
    d.link.show(this.displayFor(id));
    if (this.previews.has(id)) d.link.preview(this.previews.get(id));
    if (this.spinning) d.link.spin(this.spinFor(id));
    this.emit('ready', id);
    if (d.via === 'usb') this.pairOverUsb(d);
    this.syncRadio();
    this.changed();
  }

  /** The legacy cube, updated, says its id: its entry takes it, name and finish kept. */
  migrate(from, to) {
    const old = this.entry(from);
    if (!old) return;
    if (this.entry(to)) this.registry.cubes = this.registry.cubes.filter((c) => c !== old);
    else old.id = to;
    if (this.newcomer === from) this.newcomer = to;
    this.save();
    this.log(`cube ${from} is ${to}`);
    // Its sessions follow it first (main.js), before the hub forgets the old id.
    this.emit('renamed', { from, to });
    this.emit('registry', this.ids);
  }

  /**
   * Every time a cube answers over USB: gives it this app's secret, so that it can be reached over
   * Bluetooth once unplugged. The same secret again changes nothing on the cube.
   */
  async pairOverUsb(d) {
    if (!this.registry.secret) { this.registry.secret = bluetooth.newSecret(); this.save(); }
    const ok = await d.link.pair(this.registry.secret);
    if (this.devices.get(d.key) !== d || !d.link.ready) return;  // unplugged meanwhile
    d.wireless = ok ? 'paired' : 'unsupported';
    const entry = this.entry(d.id);
    this.log(ok ? `cube ${d.id} paired: it carries on over Bluetooth once unplugged` : `cube ${d.id} not paired: its firmware has no Bluetooth`);
    if (ok && entry && !entry.paired) { entry.paired = true; this.save(); }
    // macOS asks for Bluetooth access now, while the cube is in front of the user, rather than once unplugged.
    if (ok) this.radio.prepare();
    this.syncRadio();
    this.changed();
  }

  /** Over Bluetooth while a paired cube isn't reached otherwise; never for the ones on USB. */
  syncRadio() {
    const skip = [...this.held];
    for (const [id, pid] of this.peripherals) if (this.reached(id, 'usb') || this.forgotten.has(id)) skip.push(pid);
    this.radio.skip(skip);
    const missing = this.registry.legacy || this.registry.cubes.some((c) => c.paired && !this.reached(c.id));
    if (this.registry.secret && missing) this.radio.start(this.registry.secret); else this.radio.stop();
  }

  /** A cube of the registry, as the window and the menu show it, with what reaches it now. */
  cubeStatus(c) {
    const d = this.deviceOf(c.id);
    return {
      ...c,
      board: d && d.via === 'usb' ? d.board : null,
      via: d ? d.via : null,
      link: d ? d.state : { state: 'off' },
      wireless: d ? d.wireless : null,
      flash: d ? d.flash : null,
      offer: d ? this.offerFor(d) : null,
      bluetooth: this.bluetooth,  // not reached: looked for over Bluetooth, or why it can't be
      usbError: this.usbError,
    };
  }

  /** A board that isn't a cube it can drive, as the window shows it. */
  boardStatus(d) {
    return {
      key: d.key, board: d.board, via: d.via, link: d.state, flash: d.flash, offer: this.offerFor(d),
      needsId: d.conflict, wireless: null, paired: false, bluetooth: this.bluetooth, usbError: null,
    };
  }

  compute() {
    const loose = [...this.devices.values()].filter((d) => d.conflict
      || (!d.id && (d.via === 'usb' || ['incompatible', 'no-firmware'].includes(d.state.state))));
    return {
      cubes: this.registry.cubes.map((c) => this.cubeStatus(c)),
      boards: loose.map((d) => this.boardStatus(d)),
      bluetooth: this.bluetooth,
      usbError: this.usbError,
      firmware: this.bundled && { version: this.bundled.version, pin: this.bundled.pin },
      newcomer: this.newcomer,
    };
  }

  changed() {
    this.status = this.compute();
    for (const d of this.devices.values()) {
      const o = this.offerFor(d);
      const key = `${d.id || d.key}:${o && o.from}>${o && o.to}`;
      if (!o || o.action !== 'update' || this.announced.has(key)) continue;
      this.announced.add(key);
      this.log(`cube firmware ${o.from} on ${this.nameOf(d)}: ${o.to} available`);
      this.emit('offer', o, this.nameOf(d));
    }
    this.emit('change');
  }
}

/**
 * Cubes gone out of reach: the sessions on one come off it (main.js), as a session goes only on a
 * connected cube. A short gap doesn't count (unplugged, then reached over Bluetooth; a restart), nor
 * a firmware being written.
 */
class Absence {
  constructor(grace = 20000) {
    this.grace = grace;
    this.since = new Map();   // id → when it went out of reach, or null once reported
  }

  /** When this cube lets its sessions go (`at`, after `of` ms in all), or null: within reach, or already done. */
  countdown(id) {
    const since = this.since.get(id);
    return since === undefined || since === null ? null : { at: since + this.grace, of: this.grace };
  }

  /** The status' cubes, now: the ids out of reach for `grace` ms, each reported once until it is back. */
  check(cubes, now = Date.now()) {
    const gone = [];
    const known = new Set();
    for (const c of cubes) {
      known.add(c.id);
      const there = (c.link && c.link.state === 'ready' && (c.board || c.via === 'bluetooth')) || (c.flash && c.flash.state === 'flashing');
      if (there) this.since.delete(c.id);
      else if (!this.since.has(c.id)) this.since.set(c.id, now);
      else if (this.since.get(c.id) !== null && now - this.since.get(c.id) >= this.grace) {
        gone.push(c.id);
        this.since.set(c.id, null);
      }
    }
    for (const id of this.since.keys()) if (!known.has(id)) this.since.delete(id);
    return gone;
  }
}

module.exports = { Fleet, Absence, loadRegistry, saveRegistry, entryOf, LEGACY, FINISHES, NAME_LENGTH };
