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
const core = require('./lib/core');
const localHub = require('./lib/hub');
const agents = require('./lib/agents');
const icon = require('./lib/icon');
const menu = require('./lib/menu');
const setup = require('./lib/setup');
const journal = require('./lib/log');
const updates = require('./lib/updates');
const firmware = require('./lib/firmware');
const view = require('./lib/view');
const debug = require('./lib/debug');
const { focus, locate } = require('./lib/focus');
const { Cube } = require('./lib/cube');

const installer = core.load('hooks/installer');
const { STATES, LABELS, SOUNDS, AGENTS, ERRORS } = core.load('src/states');
const REFRESH_AGENTS = 5000;

// The app's part of what the window and the menu show; the cube's part is in lib/cube.js (see current()).
const status = {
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
let cube = null;      // the cube, over USB or Bluetooth, and its firmware (lib/cube.js)
let setupFile = null;
let progress = { done: false, cube: false };
let previewed = null;  // what the setup lights on the cube, put back when the window shows again
let log = () => {};    // the app's log (lib/log.js), opened at start
let quitAfterFlash = false;

// The window's Debug panel (lib/debug.js): in the app run from a clone, or with TM_ONE_DEBUG=1.
const DEBUG = debug.enabled(app.isPackaged);
let simulated = { ...debug.CHOICES };  // what Debug shows instead of the real status
let fakeFlash = null;                   // a firmware update played by Debug: { timer, progress }

/** Everything the window and the menu show: the cube's status, the app's, and what to say about the cube. */
function current() {
  let s = { ...cube.status, ...status };
  if (DEBUG) s = { ...debug.apply(s, simulated, { progress: fakeFlash && fakeFlash.progress }), simulated };
  return { ...s, connection: view.connection(s) };
}

function refreshSetup() {
  status.setup = { ...progress, pending: setup.pending(progress, cube.ready) };
}

// ---------------------------------------------------------------- menu bar
const images = {};
function cached(key, make) {
  if (!(key in images)) images[key] = make();
  return images[key];
}

/** The menu bar's pills, in the state's colour. While no cube is found: their edges alone, with no
 *  session's colour (it shows nothing), black like idle so the menu bar tints them. */
function trayImage(state, outline) {
  if (outline) state = 'idle';
  return cached(`tray:${state}:${outline ? 'outline' : 'filled'}`, () => {
    const img = nativeImage.createFromBuffer(icon.barsPng(state, 36, { outline }), { scaleFactor: 2 });
    if (icon.isTemplate(state)) img.setTemplateImage(true);
    return img;
  });
}

/** The menu's icons, named by lib/menu.js: `state:…` (a session's pills, in its state's colour), `dot:…`, `symbol:…` (SF Symbols). */
function menuIcon(name) {
  return cached(name, () => {
    const [kind, value] = name.split(':');
    if (kind === 'symbol') return nativeImage.createMenuSymbol(value);
    const img = nativeImage.createFromBuffer(kind === 'dot' ? icon.dotPng(value) : icon.barsPng(value, 32), { scaleFactor: 2 });
    if (kind === 'state' && icon.isTemplate(value)) img.setTemplateImage(true);
    return img;
  });
}

/** A session clicked in the menu: its tab or its app forward (lib/focus.js), else the window's Sessions. */
async function jump(key) {
  if (await bringForward(key)) return;
  showWindow();
}

/**
 * The session's tab or app forward (lib/focus.js). A session that doesn't know where it runs (started
 * before TM-ONE) is looked for among the running agents. False when it can't be found.
 */
async function bringForward(key) {
  const all = (status.display && status.display.sessions) || [];
  const s = all.find((x) => x.key === key);
  if (!s || process.platform !== 'darwin') return false;
  return focus(s.app ? s : { ...s, ...await locate(s, all) });
}

const MENU_ACTIONS = { open: showWindow, settings: showSettings, retry: () => cube.retry(), update: openUpdate, flash: updateCube, jump };

function electronMenu(items) {
  return items.map(({ icon: name, action, session, submenu, ...item }) => ({
    ...item,
    ...(name ? { icon: menuIcon(name) } : {}),
    ...(action ? { click: () => MENU_ACTIONS[action](session) } : {}),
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
function shownState(s = current()) {
  if (previewed && win && !win.isDestroyed() && win.isVisible()) return previewed;
  return (s.display && s.display.global) || 'idle';
}

/**
 * The menu as last built, whether it is open, and a refresh of it while it is.
 * macOS never redraws an open menu from a new one: it shows what it had when it opened. So a menu
 * that changes while open (an update's progress, a cube that connects) is closed and opened again
 * in place, at most once a second.
 */
const trayMenu = { key: '', items: null, open: false, reopening: false, timer: null, last: 0 };
const REOPEN_EVERY = 1000;

function setTrayMenu(items) {
  const built = Menu.buildFromTemplate(electronMenu(items));
  built.on('menu-will-show', () => { trayMenu.open = true; });
  built.on('menu-will-close', () => {
    trayMenu.open = false;
    if (!trayMenu.reopening) return;
    trayMenu.reopening = false;
    // Let the closing menu leave its event loop before the new one opens.
    setTimeout(() => {
      setTrayMenu(trayMenu.items);
      if (tray) tray.popUpContextMenu();
    }, 40);
  });
  tray.setContextMenu(built);
}

function reopenTrayMenu() {
  trayMenu.timer = null;
  trayMenu.last = Date.now();
  if (!trayMenu.open) { setTrayMenu(trayMenu.items); return; }
  trayMenu.reopening = true;
  tray.closeContextMenu();
  // Should the menu not say it closed, still carry on with the latest items.
  setTimeout(() => {
    if (!trayMenu.reopening) return;
    trayMenu.reopening = false;
    trayMenu.open = false;
    setTrayMenu(trayMenu.items);
  }, 500);
}

function updateTray(s = current()) {
  if (!tray) return;
  const state = shownState(s);
  tray.setImage(trayImage(state, !s.cube && s.via !== 'bluetooth'));
  tray.setToolTip(`TM-ONE · ${LABELS[state]}${s.cube ? '' : ' · no cube plugged in'}${s.debug ? ' · simulated' : ''}`);
  const items = menu.template(s, menuOptions());
  const key = JSON.stringify(items);
  if (key === trayMenu.key) return;
  trayMenu.key = key;
  trayMenu.items = items;
  if (!(trayMenu.open && process.platform === 'darwin')) { setTrayMenu(items); return; }
  if (trayMenu.timer || trayMenu.reopening) return;  // the refresh on its way takes the latest items
  trayMenu.timer = setTimeout(reopenTrayMenu, Math.max(0, trayMenu.last + REOPEN_EVERY - Date.now()));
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
  win.on('hide', () => { cube.preview(null); updateTray(); });
  win.on('show', () => { cube.preview(previewed); updateTray(); });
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
  refreshSetup();
  const s = current();
  updateTray(s);
  const json = JSON.stringify(s);
  if (json === lastSent) return;
  lastSent = json;
  if (win && !win.isDestroyed()) win.webContents.send('status', s);
}

/** A silent notification; a click runs onClick. */
function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: true });
  if (onClick) n.on('click', onClick);
  n.show();
}

/** A sound on the cube and in the window (if sound is on there), even while it is hidden. */
function playSound(sound) {
  cube.sound(sound);
  if (win && !win.isDestroyed()) win.webContents.send('sound', sound);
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
  Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ label: 'Go to Session', click: () => bringForward(key) }, { type: 'separator' }] : []),
    s.tracked
      ? { label: `Always Ignore “${name}”`, click: () => hub.apply('rule', { cwd: s.cwd, ignore: true }) }
      : { label: `Always Follow “${name}”`, click: () => hub.apply('rule', { cwd: s.cwd, ignore: false }) },
  ]).popup({ window: win });
}

/** Settings from the window, applied by the hub. Returns the new display, or null. */
function hubActions() {
  ipcMain.handle('mode', (_e, mode) => hub.apply('mode', { mode }));
  // Sessions simulated by Debug (lib/debug.js) aren't the hub's: following them changes nothing.
  ipcMain.handle('track', (_e, key, track) => (String(key).includes(':debug-') ? null : hub.apply('track', { key, track: Boolean(track) })));
  ipcMain.handle('session-menu', (_e, key) => sessionMenu(String(key)));
  ipcMain.handle('focus-session', (_e, key) => bringForward(String(key)));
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
    publish();
    return status.setup;
  });
  ipcMain.handle('preview', (_e, state, sound) => {
    previewed = STATES.includes(state) ? state : null;
    if (win && win.isVisible()) cube.preview(previewed);
    if (sound && previewed && SOUNDS[previewed]) playSound(SOUNDS[previewed]);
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
    detail: 'This removes TM-ONE from Claude Code and Codex (its hooks) and deletes TM-ONE\'s settings.',
  });
  if (response !== 0) return;
  await hub.stop();  // nothing must save settings once they are deleted
  await cube.close();  // the cube goes back to its white dot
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
  announceUpdate(update);
}

function announceUpdate(update) {
  notify(`TM-ONE ${update.version} is available`, 'Click to download it, then quit TM-ONE and drag the new one to Applications.', openUpdate);
}

function openUpdate() {
  const update = current().update;
  if (update && update.debug) { log(`debug: would download TM-ONE ${update.version}`); shell.openExternal(`https://github.com/${REPO}/releases`); return; }
  if (update && /^https:\/\//.test(update.download)) shell.openExternal(update.download);
}

/** The window's Check for updates: { update } (null when this is the latest), or { error } when GitHub can't be reached. */
async function checkForUpdates() {
  if (DEBUG && simulated.app !== 'real') {
    const s = current();
    return s.updateCheck && s.updateCheck.error ? { error: s.updateCheck.error } : { update: s.update || null };
  }
  try {
    const update = await updates.check({ repo: REPO, current: app.getVersion(), strict: true });
    showUpdate(update);
    return { update };
  } catch (e) {
    log(`update check failed: ${e.message}`);
    return { error: e.message };
  }
}

// ---------------------------------------------------------------- the cube
/** Before installing TM-ONE on a board that runs something else (lib/cube.js, update). */
async function confirmInstall(board, bundled) {
  const parent = win && !win.isDestroyed() && win.isVisible() ? [win] : [];
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox(...parent, {
    type: 'warning',
    buttons: ['Install', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Install TM-ONE on the board on ${board.name}?`,
    detail: 'This replaces whatever the board runs now. Do it only on the board of your cube, a XIAO ESP32-S3. '
      + `The matrix must be wired to ${bundled.pin}; for another pin, use firmware/flash.sh --pin.`,
  });
  return response === 0;
}

/** Writes the firmware this app carries onto the cube; a quit asked meanwhile happens once it is done. */
async function updateCube() {
  if (DEBUG && debug.offersFirmware(simulated)) { playFlash(); return; }
  await cube.update();
  if (quitAfterFlash) app.quit();
}

function startCube(bundled) {
  cube = new Cube({ pairingFile: path.join(app.getPath('userData'), 'cube.json'), bundled, confirm: confirmInstall, log: (line) => log(line) });
  cube.on('change', publish);
  // A cube answering for the first time opens the window on the setup, even at login.
  cube.on('ready', () => { refreshSetup(); if (status.setup.pending) showWindow(); });
  cube.on('plugged', (board) => { showWindow(); notify('TM-ONE plugged in', `Cube detected on ${board.name}.`); });
  cube.on('unplugged', (paired) => notify('TM-ONE unplugged', paired ? 'It carries on over Bluetooth.' : 'The app keeps showing the cube.'));
  cube.on('offer', announceOffer);
  cube.on('updated', announceUpdated);
  cube.start();
}

function announceOffer(o) {
  notify('Update your cube', `TM-ONE can update its firmware from ${o.from} to ${o.to}.${o.usb ? '' : ' Plug it in first.'}`, showWindow);
}

function announceUpdated(version) {
  notify('Cube updated', `Firmware ${version}: it restarts, then connects again.`);
}

// ---------------------------------------------------------------- debug
/** Debug › a box ticked or unticked ("group:option", "group:real" or "reset"): the window and the menu show it, with its notification. */
function simulate(pick) {
  const before = simulated;
  simulated = debug.choose(simulated, pick);
  if (simulated === before) return;
  stopFlash();
  log(`debug: ${pick === 'reset' ? 'back to the real status' : pick}`);
  // Being written: played from the start, as Update the Cube would.
  if (simulated.cube === 'flashing') { playFlash(); return; }
  publish();
  const s = current();
  if (simulated.app !== before.app && simulated.app === 'available') announceUpdate(s.update);
  if (simulated.cube !== before.cube && s.offer && s.offer.action === 'update') announceOffer(s.offer);
}

/**
 * Update the Cube while Debug shows a firmware to write, played as lib/cube.js does it: its progress
 * (about 5 s), then the board restarts and the app connects to it again, then it is ready on its new
 * firmware. Nothing is written.
 */
function playFlash() {
  stopFlash();
  simulated = { ...simulated, cube: 'flashing' };
  const flash = { progress: 0, timer: null };
  fakeFlash = flash;
  log('debug: playing a firmware update, nothing is written');
  publish();
  flash.timer = setInterval(() => {
    flash.progress = Math.min(1, flash.progress + 0.04);
    if (flash.progress < 1) { publish(); return; }
    clearInterval(flash.timer);
    const { to } = current().flash;
    simulated = { ...simulated, cube: 'connecting' };  // restarting, then connecting again
    publish();
    announceUpdated(to);
    flash.timer = setTimeout(() => {
      if (fakeFlash !== flash) return;
      fakeFlash = null;
      simulated = { ...simulated, cube: 'usb' };
      publish();
    }, 2500);
  }, 200);
}

function stopFlash() {
  if (fakeFlash) { clearInterval(fakeFlash.timer); clearTimeout(fakeFlash.timer); }
  fakeFlash = null;
}

function toolAction(uninstall) {
  return (_e, id) => {
    // Agents simulated by Debug: their buttons must not touch the real hooks.
    if (DEBUG && simulated.agents !== 'real') {
      log(`debug: would ${uninstall ? 'disconnect' : 'connect'} ${id}`);
      return { ok: true, message: '' };
    }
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
  const bundled = firmware.load(firmware.firmwareDir());
  if (DEBUG) log('debug: the window has a Debug panel (TM_ONE_DEBUG=0 hides it)');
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
  startCube(bundled);

  ipcMain.handle('status', () => current());
  ipcMain.handle('words', () => ({ labels: LABELS, agents: AGENTS, errors: ERRORS }));
  ipcMain.handle('connect', toolAction(false));
  ipcMain.handle('disconnect', toolAction(true));
  ipcMain.handle('retry-link', () => cube.retry());
  ipcMain.handle('update-cube', () => { updateCube(); });
  ipcMain.handle('open-update', openUpdate);
  ipcMain.handle('check-updates', checkForUpdates);
  ipcMain.handle('uninstall', () => { uninstall(); });
  ipcMain.handle('debug', () => (DEBUG ? { groups: debug.GROUPS } : null));
  ipcMain.handle('simulate', (_e, pick) => { if (DEBUG) simulate(String(pick)); });
  hubActions();
  setupActions();

  hub = localHub.run({
    log: (line) => log(line),
    onState(display) { status.display = display; cube.show(display); publish(); },
    onSound: playSound,
    onStatus(up, message) {
      if (up !== status.hub || message !== status.hubError) log(up ? 'hub listening on localhost:4747' : `hub not listening: ${message}`);
      status.hub = up;
      status.hubError = message;
      publish();
    },
  });
  status.display = hub.display();
  cube.show(status.display);
  publish();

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
    if (cube && cube.flashing) {
      e.preventDefault();
      if (!quitAfterFlash) notify('Updating the cube', 'TM-ONE quits as soon as the update is written.');
      quitAfterFlash = true;
      return;
    }
    quitting = true;
    // Say goodbye to the cube before leaving: otherwise it would show the last state for 30 s.
    if (!released && cube && cube.ready) {
      e.preventDefault();
      released = true;
      cube.close().finally(() => app.quit());
    }
  });
  // Ctrl-C in `npm start`, `kill`, a closed terminal: Node would exit at once, without
  // before-quit, and the cube would stay lit for 30 s. Quit properly instead.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => app.quit());
  // After the goodbye (a cube over Bluetooth hears it too): otherwise the app never exits (lib/bluetooth.js, shutdown).
  app.on('will-quit', () => { if (cube) cube.shutdown(); });
  app.on('window-all-closed', () => { /* stay in the menu bar */ });
  app.whenReady().then(start);
}
