'use strict';
/**
 * TM-ONE desktop app.
 *
 * Lives in the menu bar (the system tray on Windows and Linux), and:
 *   - opens its window when the cube is plugged in (USB, Espressif vendor id),
 *   - sends it the display over USB serial, once its firmware has answered,
 *   - pairs with it over USB, then reaches it over Bluetooth while it isn't plugged in,
 *   - updates its firmware over USB (or installs it on a bare board), from the one it carries,
 *   - finds Claude Code and Codex on this computer and connects them in one click,
 *   - runs the local hub, which every hook talks to, and shows the cube: the only place it is shown,
 *   - walks through a first-run setup: plug the cube in, connect the agents, try it,
 *   - uninstalls TM-ONE from the computer, from its window.
 *
 *   cd desktop && npm install && npm start
 */
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, nativeTheme, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const installer = require('./lib/core').load('hooks/installer');
const usb = require('./lib/usb');
const localHub = require('./lib/hub');
const agents = require('./lib/agents');
const icon = require('./lib/icon');
const menu = require('./lib/menu');
const setup = require('./lib/setup');
const journal = require('./lib/log');
const updates = require('./lib/updates');
const { Link, devicePath } = require('./lib/link');
const bluetooth = require('./lib/bluetooth');
const firmware = require('./lib/firmware');
const flasher = require('./lib/flasher');

const REFRESH_AGENTS = 5000;
const STATES = ['idle', 'thinking', 'waiting', 'done'];
const SOUNDS = { waiting: 'chime', done: 'ding' };

const status = {
  cube: null,          // { path, name, named, vendorId, productId } or null
  usbError: null,
  link: { state: 'off' },  // the link to the cube: off | connecting | ready | no-firmware | incompatible | error
  via: null,           // what the link goes through: 'usb' | 'bluetooth' | null
  paired: false,       // a cube took this app's secret: it can be reached over Bluetooth
  wireless: null,      // the cube plugged in now: 'paired' | 'unsupported' (firmware without Bluetooth) | null
  bluetooth: { state: 'off' },  // the search over Bluetooth, see lib/bluetooth.js (Radio)
  firmware: null,      // { version, pin }: the firmware this app carries, or null (see lib/firmware.js)
  offer: null,         // what to offer for the cube: install, or update (lib/firmware.js, offer)
  flash: null,         // { state: 'flashing' | 'done' | 'failed', to, progress?, message? }
  hub: false,          // the local hub listens on localhost:4747
  hubError: null,      // why it doesn't, when it doesn't
  display: null,       // GET /api/state
  tools: [],           // agents.detect()
  running: {},         // { claude: n, codex: n }
  setup: null,         // { done, cube, pending: 'all' | 'cube' | null }, see lib/setup.js
  login: null,         // { packaged, on }: open at login
  update: null,        // { version, page, download }: a newer release on GitHub, see lib/updates.js
  version: app.getVersion(),
};

let tray = null;
let win = null;
let quitting = false;
let released = false;
let hub = null;       // the local hub, run by the app (lib/hub.js)
let setupFile = null;
let progress = { done: false, cube: false };
let previewed = null;  // what the setup lights on the cube, put back when the window shows again
let log = () => {};    // the app's log (lib/log.js), opened at start
let pairingFile = null;
let pairing = { secret: null, paired: false };  // see lib/bluetooth.js (loadPairing)
let held = false;      // Bluetooth stopped on a cube it can't talk to, until Try Again
let bundled = null;    // the firmware this app carries (lib/firmware.js, load)
let flashing = false;  // writing it: nothing else may touch the port, and quitting waits
let quitAfterFlash = false;
let announced = null;  // the update already announced in a notification

function refreshSetup() {
  status.setup = { ...progress, pending: setup.pending(progress, status.link.state === 'ready') };
}

const link = new Link({
  log: (line) => log(line),
  onStatus(s) {
    log(`cube link${status.via ? ` (${status.via})` : ''}: ${s.state}${s.version ? `, firmware ${s.version}` : ''}${s.message ? `: ${s.message}` : ''}`);
    status.link = s;
    if (status.via === 'bluetooth') {
      if (s.state === 'off' || s.state === 'error') status.via = null;  // the search starts again (lib/bluetooth.js)
      // A cube that can't be talked to would be found, then let go, again and again: wait for Try Again.
      if (s.state === 'incompatible' || s.state === 'no-firmware') { held = true; radio.stop(); }
    }
    refreshSetup();
    // A cube answering for the first time opens the window on the setup, even at login.
    if (s.state === 'ready' && status.setup.pending) showWindow();
    if (s.state === 'ready' && status.via === 'usb') pairOverUsb();
    if (s.state === 'ready' && status.flash && status.flash.state !== 'flashing') status.flash = null;
    publish();
  },
});

// ---------------------------------------------------------------- bluetooth
const radio = new bluetooth.Radio({
  log: (line) => log(line),
  onStatus(s) {
    log(`bluetooth: ${s.state}${s.refused ? ` (a cube nearby: ${s.refused})` : ''}${s.message ? `: ${s.message}` : ''}`);
    status.bluetooth = s;
    publish();
  },
  onPort(port, peripheral) {
    if (status.cube) { port.close(); return; }  // plugged in meanwhile: USB wins
    link.detach();  // whatever it showed before (an old error): its "off" must not reach this connection
    status.via = 'bluetooth';
    link.attach(`bluetooth:${peripheral.id}`, async () => port);
  },
});

/** Over Bluetooth while a paired cube isn't plugged in; never while it is. */
function syncRadio() {
  if (pairing.paired && !status.cube && !held) radio.start(pairing.secret); else radio.stop();
}

/**
 * Every time the cube answers over USB: gives it this app's secret, so that it can be reached over
 * Bluetooth once unplugged. The same secret again changes nothing on the cube.
 */
async function pairOverUsb() {
  if (!pairing.secret) pairing = bluetooth.savePairing(pairingFile, { secret: bluetooth.newSecret(), paired: false });
  const ok = await link.pair(pairing.secret);
  if (status.via !== 'usb' || !link.ready) return;  // unplugged meanwhile
  status.wireless = ok ? 'paired' : 'unsupported';
  log(ok ? 'cube paired: it carries on over Bluetooth once unplugged' : 'cube not paired: its firmware has no Bluetooth');
  if (ok && !pairing.paired) pairing = bluetooth.savePairing(pairingFile, { ...pairing, paired: true });
  status.paired = pairing.paired;
  // macOS asks for Bluetooth access now, while the cube is in front of the user, rather than once unplugged.
  if (ok) radio.prepare();
  publish();
}

// ---------------------------------------------------------------- menu bar
const images = {};
function cached(key, make) {
  if (!(key in images)) images[key] = make();
  return images[key];
}

function trayImage(state) {
  return cached(`tray:${state}`, () => {
    const img = nativeImage.createFromBuffer(icon.cubePng(state), { scaleFactor: 2 });
    if (icon.isTemplate(state)) img.setTemplateImage(true);
    return img;
  });
}

/** The menu's icons, named by lib/menu.js: `state:…` (the menu bar cube), `dot:…`, `symbol:…` (SF Symbols). */
function menuIcon(name) {
  return cached(name, () => {
    const [kind, value] = name.split(':');
    if (kind === 'symbol') return nativeImage.createMenuSymbol(value);
    const img = nativeImage.createFromBuffer(kind === 'dot' ? icon.dotPng(value) : icon.cubePng(value, 32), { scaleFactor: 2 });
    if (kind === 'state' && icon.isTemplate(value)) img.setTemplateImage(true);
    return img;
  });
}

const MENU_ACTIONS = { open: showWindow, settings: showSettings, retry: retryLink, update: openUpdate, flash: updateCube };

function electronMenu(items) {
  return items.map(({ icon: name, action, submenu, ...item }) => ({
    ...item,
    ...(name ? { icon: menuIcon(name) } : {}),
    ...(action ? { click: () => MENU_ACTIONS[action]() } : {}),
    ...(submenu ? { submenu: electronMenu(submenu) } : {}),
  }));
}

/** What this menu can show: headers from macOS 14, second lines from 14.4, SF Symbols on macOS. */
function menuOptions() {
  const mac = process.platform === 'darwin';
  const [major = 0, minor = 0] = mac ? process.getSystemVersion().split('.').map(Number) : [];
  return {
    headers: mac && major >= 14,
    sublabels: mac && (major > 14 || (major === 14 && minor >= 4)),
    symbols: mac,
  };
}

/** What the cube shows: the window's test light while the window is open, otherwise the agents. */
function shownState() {
  if (previewed && win && !win.isDestroyed() && win.isVisible()) return previewed;
  return (status.display && status.display.global) || 'idle';
}

function updateTray() {
  if (!tray) return;
  const state = shownState();
  tray.setImage(trayImage(state));
  tray.setToolTip(`TM-ONE · ${menu.STATES[state]}${status.cube ? '' : ' · no cube plugged in'}`);
  tray.setContextMenu(Menu.buildFromTemplate(electronMenu(menu.template(status, menuOptions()))));
}

// ---------------------------------------------------------------- window
/** The window's background (ui/style.css), light or dark like the system: no white flash before the page. */
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#1E1E20' : '#F7F7F8');

function createWindow() {
  win = new BrowserWindow({
    width: 880,
    height: 620,
    minWidth: 760,
    minHeight: 540,
    show: false,
    title: 'TM-ONE',
    backgroundColor: windowBackground(),
    // macOS: no title bar, the sidebar runs to the top and holds the traffic lights.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 21, y: 21 } } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  // Closing hides: the app stays in the menu bar.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  // The window's test light only lasts while someone looks at it, on the cube and in the menu bar.
  win.on('hide', () => { link.preview(null); updateTray(); });
  win.on('show', () => { link.preview(previewed); updateTray(); });
  // A menu bar app has no Dock icon, except while its window is open (so Cmd-Tab finds it).
  if (process.platform === 'darwin' && app.dock) {
    win.on('show', () => app.dock.show());
    win.on('hide', () => app.dock.hide());
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
}

/** Menu bar › Settings…: the window, on its General section (login, updates, setup, uninstall). */
function showSettings() {
  showWindow();
  win.webContents.send('open-settings');
}

let lastSent = '';
function publish() {
  refreshOffer();
  updateTray();
  const json = JSON.stringify(status);
  if (json === lastSent) return;
  lastSent = json;
  if (win && !win.isDestroyed()) win.webContents.send('status', status);
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
}

// ---------------------------------------------------------------- agents
async function refreshAgents() {
  status.tools = agents.detect();
  status.running = await agents.running();
  publish();
}

/**
 * A session's menu, from its ⋯ button or a right click in Sessions: always ignore its project,
 * or follow it again. The change reaches the window through the live display.
 */
function sessionMenu(key) {
  const s = ((status.display && status.display.sessions) || []).find((x) => x.key === key);
  if (!s || !s.cwd || !s.project || !win || win.isDestroyed()) return;
  const name = s.project;
  Menu.buildFromTemplate([s.tracked
    ? { label: `Always Ignore “${name}”`, click: () => hub.apply('rule', { cwd: s.cwd, ignore: true }) }
    : { label: `Always Follow “${name}”`, click: () => hub.apply('rule', { cwd: s.cwd, ignore: false }) },
  ]).popup({ window: win });
}

/** Settings from the window, applied by the hub. Returns the new display, or null. */
function hubActions() {
  ipcMain.handle('mode', (_e, mode) => hub.apply('mode', { mode }));
  ipcMain.handle('track', (_e, key, track) => hub.apply('track', { key, track: Boolean(track) }));
  ipcMain.handle('session-menu', (_e, key) => sessionMenu(String(key)));
}

function loginStatus() {
  const login = app.getLoginItemSettings();
  // macOS may ask the user to allow it first: System Settings › General › Login Items.
  status.login = { packaged: app.isPackaged, on: login.openAtLogin, approval: login.status === 'requires-approval' };
}

/** The packaged app on macOS: TM-ONE.app, whose Node.js runs the hooks (hooks/tm-one-node). */
const bundle = () => (app.isPackaged && process.platform === 'darwin' ? path.resolve(process.execPath, '..', '..', '..') : null);

/**
 * First run of the packaged app, opened from Downloads or from the disk image: offer to move it
 * to Applications first. Elsewhere macOS may run it from a temporary place, which the hooks would lose.
 */
async function offerApplicationsFolder() {
  if (!bundle() || progress.done || app.isInApplicationsFolder()) return;
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Move to Applications', 'Not now'],
    defaultId: 0,
    cancelId: 1,
    message: 'Move TM-ONE to the Applications folder?',
    detail: 'It will keep working from there, and open again on its own.',
  });
  if (response !== 0) return;
  try { app.moveToApplicationsFolder(); } catch (e) { dialog.showErrorBox('TM-ONE could not be moved', e.message); }
}

function setLogin(on) {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: Boolean(on) });
  loginStatus();
  publish();
  return status.login;
}

/** The setup window: its progress, and the light it puts on the cube (with its sound, on request). */
function setupActions() {
  ipcMain.handle('setup', (_e, patch) => {
    progress = setup.save(setupFile, progress, patch);
    refreshSetup();
    publish();
    return status.setup;
  });
  ipcMain.handle('preview', (_e, state, sound) => {
    previewed = STATES.includes(state) ? state : null;
    if (win && win.isVisible()) link.preview(previewed);
    if (sound && previewed && SOUNDS[state]) link.sound(SOUNDS[state]);
    updateTray();
  });
  ipcMain.handle('login', (_e, on) => setLogin(on));
}

// ---------------------------------------------------------------- uninstall
/** The app's own folders (data, log) can only go once it has quit: Electron writes to them until the very end. */
function removeOwnDataAfterQuit() {
  const dirs = [app.getPath('userData'), app.getPath('logs')].filter((d) => /tm-?one/i.test(path.basename(d)));
  if (process.platform === 'win32' || !dirs.length) return;
  app.once('will-quit', () => {
    spawn('/bin/sh', ['-c', 'sleep 2; rm -rf "$@"', 'sh', ...dirs], { detached: true, stdio: 'ignore' }).unref();
  });
}

/** Removes TM-ONE from this computer, as `tm-one uninstall` does, then quits. Asked from the window. */
async function uninstall() {
  const parent = win && !win.isDestroyed() && win.isVisible() ? [win] : [];  // a sheet on the window
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox(...parent, {
    type: 'warning',
    buttons: ['Uninstall', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Uninstall TM-ONE from this computer?',
    detail: 'This removes TM-ONE from Claude Code and Codex (its hooks) and deletes TM-ONE\'s settings. '
      + 'Backups of the board\'s firmware are kept.',
  });
  if (response !== 0) return;
  await hub.stop();  // nothing must save settings once they are deleted
  await link.close();  // the cube goes back to its white dot
  const out = [];
  let code;
  try {
    code = installer.run(['uninstall'], { log: (m) => out.push(m), error: (m) => out.push(m), appData: false });
  } catch (e) {
    out.push(e.message);
    code = 1;
  }
  if (code === 0) {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: false });
    removeOwnDataAfterQuit();
  }
  await dialog.showMessageBox(...parent, {
    type: code === 0 ? 'info' : 'error',
    buttons: ['Quit'],
    message: code === 0 ? 'TM-ONE is uninstalled.' : 'TM-ONE could not be fully uninstalled.',
    detail: out.join('\n') + (code === 0 && app.isPackaged ? '\n\nYou can now move TM-ONE to the Trash.' : ''),
  });
  app.quit();
}

// ---------------------------------------------------------------- updates
const REPO = updates.repoOf(require('./package.json').repository);
let notified = null;  // the version already announced in a notification

function showUpdate(update) {
  status.update = update;
  publish();
  if (!update || notified === update.version) return;
  notified = update.version;
  log(`update available: ${update.version}`);
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: `TM-ONE ${update.version} is available`,
    body: 'Click to download it, then quit TM-ONE and drag the new one to Applications.',
    silent: true,
  });
  n.on('click', openUpdate);
  n.show();
}

function openUpdate() {
  if (status.update && /^https:\/\//.test(status.update.download)) shell.openExternal(status.update.download);
}

/** The window's Check for updates: { update } (null when this is the latest), or { error } when GitHub can't be reached. */
async function checkForUpdates() {
  try {
    const update = await updates.check({ repo: REPO, current: app.getVersion(), strict: true });
    showUpdate(update);
    return { update };
  } catch (e) {
    log(`update check failed: ${e.message}`);
    return { error: e.message };
  }
}

// ---------------------------------------------------------------- the cube's firmware
/** What to offer for the cube; a newer firmware is announced once, in a notification. */
function refreshOffer() {
  status.offer = flashing ? null : firmware.offer(status, bundled);
  const o = status.offer;
  if (!o || o.action !== 'update' || announced === `${o.from}>${o.to}`) return;
  announced = `${o.from}>${o.to}`;
  log(`cube firmware ${o.from}: ${o.to} available`);
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: 'Update your cube',
    body: `TM-ONE can update its firmware from ${o.from} to ${o.to}.${o.usb ? '' : ' Plug it in first.'}`,
    silent: true,
  });
  n.on('click', showWindow);
  n.show();
}

/**
 * Writes the firmware this app carries onto the cube plugged in (lib/flasher.js): an update, or an
 * install on a board without it, asked first. The link lets go of the port meanwhile, and takes it
 * back once the board has restarted.
 */
async function updateCube() {
  const o = firmware.offer(status, bundled);
  const cube = status.cube;
  if (flashing || !o || !o.usb || !cube) return;
  if (o.action === 'install') {
    const parent = win && !win.isDestroyed() && win.isVisible() ? [win] : [];
    app.focus({ steal: true });
    const { response } = await dialog.showMessageBox(...parent, {
      type: 'warning',
      buttons: ['Install', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Install TM-ONE on the board on ${cube.name}?`,
      detail: 'This replaces whatever the board runs now. Do it only on the board of your cube, a XIAO ESP32-S3. '
        + `The matrix must be wired to ${bundled.pin}; for another pin, use firmware/flash.sh --pin.`,
    });
    if (response !== 0 || flashing || status.cube !== cube) return;
  }
  let parts;
  try {
    parts = firmware.read(bundled);
  } catch (e) {
    status.flash = { state: 'failed', to: o.to, message: e.message };
    publish();
    return;
  }
  flashing = true;
  status.flash = { state: 'flashing', to: o.to, progress: 0 };
  publish();
  log(`firmware ${o.to}: writing it on ${cube.name}${o.from ? `, over ${o.from}` : ''}`);
  await link.close();  // the cube says goodbye, and the port is free
  let shown = 0;
  try {
    await flasher.flash({
      path: devicePath(cube.path), usb: cube, parts, log,
      onProgress(p) {
        if (p - shown < 0.02 && p < 1) return;
        shown = p;
        status.flash = { state: 'flashing', to: o.to, progress: p };
        publish();
      },
    });
    status.flash = { state: 'done', to: o.to };
    log(`firmware ${o.to}: written`);
    notify('Cube updated', `Firmware ${o.to}: it restarts, then connects again.`);
  } catch (e) {
    status.flash = { state: 'failed', to: o.to, message: e.message };
    log(`firmware ${o.to}: failed: ${e.message}`);
  } finally {
    flashing = false;
    publish();
  }
  if (quitAfterFlash) { app.quit(); return; }
  // The board restarts on its new firmware: talk to it again once it is up.
  setTimeout(() => {
    if (flashing || !status.cube) return;
    status.via = 'usb';
    link.attach(status.cube.path);
  }, 1500);
}

function retryLink() {
  if (status.cube) { link.attach(status.cube.path); return; }
  held = false;
  radio.retry();
  syncRadio();
}

function toolAction(uninstall) {
  return (_e, id) => {
    const result = agents.connect(id, { uninstall, app: bundle() });
    log(`${uninstall ? 'disconnect' : 'connect'} ${id}: ${result.ok ? 'done' : `failed\n${result.message}`}`);
    refreshAgents();
    return result;
  };
}

// ---------------------------------------------------------------- start
async function start() {
  if (process.platform === 'darwin' && app.dock) app.dock.hide();
  log = journal.open(app.getPath('logs'), { echo: !app.isPackaged });
  log(`TM-ONE ${app.getVersion()} started${app.isPackaged ? '' : ' from a clone'} · ${process.platform} ${process.getSystemVersion()}`);

  setupFile = path.join(app.getPath('userData'), 'setup.json');
  progress = setup.load(setupFile);
  refreshSetup();
  pairingFile = path.join(app.getPath('userData'), 'cube.json');
  pairing = bluetooth.loadPairing(pairingFile);
  status.paired = pairing.paired;
  bundled = firmware.load(firmware.firmwareDir());
  status.firmware = bundled && { version: bundled.version, pin: bundled.pin };
  log(bundled ? `carries the cube's firmware ${bundled.version}` : 'carries no cube firmware: scripts/firmware.js build adds it');
  // The cube only lights up while the app runs: on a first run, open at login by default (unticked in Settings).
  if (app.isPackaged && !progress.done) app.setLoginItemSettings({ openAtLogin: true });
  loginStatus();
  // The hooks run this version's relay, and find the app where it is now, even after it was moved.
  if (bundle()) {
    const refreshed = agents.refresh(bundle());
    if (refreshed) log(`hooks refreshed: ${refreshed.ok ? 'done' : `failed\n${refreshed.message}`}`);
    installer.recordApp(bundle());
  }

  tray = new Tray(trayImage('idle'));
  updateTray();

  ipcMain.handle('status', () => status);
  ipcMain.handle('connect', toolAction(false));
  ipcMain.handle('disconnect', toolAction(true));
  ipcMain.handle('retry-link', retryLink);
  ipcMain.handle('update-cube', () => { updateCube(); });
  ipcMain.handle('open-update', openUpdate);
  ipcMain.handle('check-updates', checkForUpdates);
  ipcMain.handle('uninstall', () => { uninstall(); });
  hubActions();
  setupActions();

  usb.watch({
    onChange(cube, before, initial) {
      log(cube ? `board plugged in: ${cube.name} (USB ${cube.vendorId}:${cube.productId})` : 'board unplugged');
      // Writing the firmware: the board may come and go as it restarts. updateCube() takes it back.
      if (flashing) { status.cube = cube; publish(); return; }
      if (status.flash && status.flash.state === 'failed') status.flash = null;
      status.cube = cube;
      status.usbError = null;
      status.wireless = null;
      held = false;
      if (cube) {
        radio.stop();
        status.via = 'usb';
        link.attach(cube.path);
      } else {
        if (status.via === 'usb') { status.via = null; link.detach(); }
        syncRadio();  // a paired cube carries on over Bluetooth
      }
      publish();
      if (cube && !initial) {
        showWindow();
        notify('TM-ONE plugged in', `Cube detected on ${cube.name}.`);
      }
      if (!cube && before && !initial) {
        notify('TM-ONE unplugged', pairing.paired ? 'It carries on over Bluetooth.' : 'The app keeps showing the cube.');
      }
    },
    onError(e) { log(`USB detection unavailable: ${e.message}`); status.usbError = e.message; publish(); },
  });

  hub = localHub.run({
    log: (line) => log(line),
    onState(display) { status.display = display; link.show(display); publish(); },
    onSound(sound) {
      link.sound(sound);
      // The window plays it too (if sound is on there), even while hidden.
      if (win && !win.isDestroyed()) win.webContents.send('sound', sound);
    },
    onStatus(up, message) {
      if (up !== status.hub || message !== status.hubError) log(up ? 'hub listening on localhost:4747' : `hub not listening: ${message}`);
      status.hub = up;
      status.hubError = message;
      publish();
    },
  });
  status.display = hub.display();
  link.show(status.display);

  refreshAgents();
  setInterval(refreshAgents, REFRESH_AGENTS).unref();
  // A newer release on GitHub: a notification, a menu item and a button in the window.
  if (app.isPackaged) updates.watch({ repo: REPO, current: app.getVersion(), onUpdate: showUpdate });

  // The window exists from the start, hidden, so that it can play sounds.
  // Opened by hand: show it. Opened at login: wait for the cube.
  createWindow();
  nativeTheme.on('updated', () => { if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground()); });
  if (!app.getLoginItemSettings().wasOpenedAtLogin || status.setup.pending) showWindow();
  await offerApplicationsFolder();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', (e) => {
    // Never in the middle of writing the cube's firmware: quit once it is done.
    if (flashing) {
      e.preventDefault();
      if (!quitAfterFlash) notify('Updating the cube', 'TM-ONE quits as soon as the update is written.');
      quitAfterFlash = true;
      return;
    }
    quitting = true;
    // Say goodbye to the cube before leaving: otherwise it would show the last state for 30 s.
    if (!released && link.ready) {
      e.preventDefault();
      released = true;
      link.close().finally(() => app.quit());
    }
  });
  // Ctrl-C in `npm start`, `kill`, a closed terminal: Node would exit at once, without
  // before-quit, and the cube would stay lit for 30 s. Quit properly instead.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => app.quit());
  // After the goodbye (a cube over Bluetooth hears it too): otherwise the app never exits (lib/bluetooth.js, shutdown).
  app.on('will-quit', () => radio.shutdown());
  app.on('window-all-closed', () => { /* stay in the menu bar */ });
  app.whenReady().then(start);
}
