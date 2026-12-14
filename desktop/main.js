'use strict';
/**
 * TM-ONE desktop app.
 *
 * Lives in the menu bar (the system tray on Windows and Linux), and:
 *   - opens its window when a cube is plugged in (USB, Espressif vendor id),
 *   - drives several cubes, each with the sessions put on it, over USB serial once its firmware
 *     has answered, or over Bluetooth once paired, while it isn't plugged in (lib/cubes.js),
 *   - updates their firmware over USB (or installs it on a bare board), from the one it carries,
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
const { Fleet, Absence, FINISHES } = require('./lib/cubes');

const installer = core.load('hooks/installer');
const { STATES, PRIORITY, LABELS, SOUNDS, AGENTS, ERRORS } = core.load('src/states');
const REFRESH_AGENTS = 5000;

// The app's part of what the window and the menu show; the cubes' part is in lib/cubes.js (see current()).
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
let fleet = null;     // the cubes, over USB or Bluetooth, and their firmware (lib/cubes.js)
let setupFile = null;
let progress = { done: false, cube: false };
let previewed = null;  // { id, state }: the light the window puts on a cube, put back when it shows again
let log = () => {};    // the app's log (lib/log.js), opened at start
let quitAfterFlash = false;

// The window's Debug panel (lib/debug.js): in the app run from a clone, or with TM_ONE_DEBUG=1.
const DEBUG = debug.enabled(app.isPackaged);
let simulated = { ...debug.CHOICES };  // what Debug shows instead of the real status
let debugEdits = {};                    // names, finishes and sounds given to Debug's own cubes: { id: patch }
let fakeFlash = null;                   // a firmware update played by Debug: { timer, progress }

/** Everything the window and the menu show: the cubes' status, the app's, and what to say about each cube. */
function current() {
  let s = { ...fleet.status, ...status };
  if (DEBUG) {
    s = { ...debug.apply(s, simulated, { progress: fakeFlash && fakeFlash.progress }), simulated };
    s.cubes = (s.cubes || []).map((c) => (debugEdits[c.id] ? { ...c, ...debugEdits[c.id] } : c));
  }
  const busy = Boolean(view.writing(s));
  return {
    ...s,
    cubes: (s.cubes || []).map((c) => ({ ...c, magnet: Boolean(((s.display && s.display.cubes) || []).find((x) => x.id === c.id)?.magnet), connection: view.connection(c, { busy }), leaves: absence.countdown(c.id) })),
    boards: (s.boards || []).map((b) => ({ ...b, connection: view.connection(b, { busy }) })),
    summary: view.summary(s),
  };
}

/** A cube the app talks to now (lib/view.js, via). */
const anyReached = (s) => (s.cubes || []).some((c) => view.via(c));

function refreshSetup() {
  status.setup = { ...progress, pending: setup.pending(progress, fleet.ready) };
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
  showPane('sessions');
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

const MENU_ACTIONS = {
  open: showWindow, sessions: () => showPane('sessions'), settings: showSettings,
  retry: (target) => fleet.retry(target), update: openUpdate, flash: updateCube, jump,
};

function electronMenu(items) {
  return items.map(({ icon: name, action, target, submenu, ...item }) => ({
    ...item,
    ...(name ? { icon: menuIcon(name) } : {}),
    ...(action ? { click: () => MENU_ACTIONS[action](target) } : {}),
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

/** What the cubes show, the most urgent of them: the window's test light while it is open, otherwise the sessions on them. */
function shownState(s = current()) {
  if (previewed && win && !win.isDestroyed() && win.isVisible()) return previewed.state;
  return ((s.display && s.display.cubes) || []).reduce((g, c) => (PRIORITY[c.global] > PRIORITY[g] ? c.global : g), 'idle');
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
  tray.setImage(trayImage(state, !anyReached(s)));
  tray.setToolTip(`TM-ONE · ${LABELS[state]} · ${s.summary.short}${s.debug ? ' · simulated' : ''}`);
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
  win.on('hide', () => { fleet.preview(null, null); fleet.spin(false); updateTray(); });
  win.on('show', () => { if (previewed) fleet.preview(previewed.id, previewed.state); updateTray(); });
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

/** The window, on one of its sections. */
function showPane(pane) {
  showWindow();
  win.webContents.send('open-pane', pane);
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

/**
 * The hub's sounds: each cube plays the one for the sessions on it, and this computer chimes for
 * the cubes whose sound is on (one sound, the most urgent), even while the window is hidden.
 */
function playSounds(sounds) {
  const chimes = [];
  for (const [id, sound] of Object.entries(sounds || {})) {
    fleet.sound(id, sound);
    const c = fleet.entry(id);
    if (c && c.sound) chimes.push(sound);
  }
  if (!chimes.length || !win || win.isDestroyed()) return;
  win.webContents.send('sound', chimes.includes('chime') ? 'chime' : chimes[0]);
}

// ---------------------------------------------------------------- agents
async function refreshAgents() {
  status.tools = agents.detect();
  status.running = await agents.running();
  publish();
}

/** Sessions simulated by Debug (lib/debug.js) aren't the hub's: putting them on a cube changes nothing. */
const simulatedSession = (key) => String(key).includes(':debug-');

/** Puts a session on a cube, or on none (null). Returns the new display, or null. */
function assign(key, cube) {
  if (simulatedSession(key)) { log(`debug: would put ${key} on ${cube || 'no cube'}`); return null; }
  return hub.apply('assign', { key, cube: cube || null });
}

/**
 * The cube a session is on, as radio items: No cube, then each cube with how many sessions it has.
 * A cube out of reach is greyed: a session goes only on a connected cube.
 */
function cubeItems(s) {
  const all = (current().display || { sessions: [] }).sessions;
  const count = (id) => all.filter((x) => x.cube === id).length;
  return [
    { label: 'No cube', type: 'radio', checked: !s.cube, click: () => assign(s.key, null) },
    ...current().cubes.map((c) => ({
      label: c.name, sublabel: count(c.id) ? `${count(c.id)} session${count(c.id) > 1 ? 's' : ''}` : undefined,
      type: 'radio', checked: s.cube === c.id, enabled: Boolean(view.via(c)), click: () => assign(s.key, c.id),
    })),
  ];
}

const sessionOf = (key) => ((current().display && current().display.sessions) || []).find((x) => x.key === key);

/**
 * A session's menu, from its ⋯ button or a right click: its cube, going to it, and always ignoring
 * its project or following it again. The change reaches the window through the live display.
 */
function sessionMenu(key) {
  const s = sessionOf(key);
  if (!s || !win || win.isDestroyed()) return;
  const name = s.project;
  Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ label: 'Go to Session', click: () => bringForward(key) }, { type: 'separator' }] : []),
    ...cubeItems(s),
    ...(s.cwd && name ? [
      { type: 'separator' },
      s.tracked
        ? { label: `Always Ignore “${name}”`, click: () => hub.apply('rule', { cwd: s.cwd, ignore: true }) }
        : { label: `Always Follow “${name}”`, click: () => hub.apply('rule', { cwd: s.cwd, ignore: false }) },
    ] : []),
  ]).popup({ window: win });
}

/** Try Again, for one cube or board, or every cube nearby. */
function retryLink(target) {
  if (DEBUG && debug.simulatedTarget(target)) { log(`debug: would connect to ${target} again`); return; }
  fleet.retry(target ? String(target) : null);
}

/** Settings from the window, applied by the hub. Returns the new display, or null. */
function hubActions() {
  ipcMain.handle('mode', (_e, mode) => hub.apply('mode', { mode }));
  ipcMain.handle('cube-mode', (_e, id, mode) => (simulatedCube(id) ? null : hub.apply('cube-mode', { id: String(id), mode })));
  ipcMain.handle('cube-magnet', (_e, id, on) => (simulatedCube(id) ? null : hub.apply('cube-magnet', { id: String(id), on: on === true })));
  ipcMain.handle('assign', (_e, key, cube) => assign(String(key), cube ? String(cube) : null));
  ipcMain.handle('session-menu', (_e, key) => sessionMenu(String(key)));
  ipcMain.handle('focus-session', (_e, key) => bringForward(String(key)));
}

/** Cubes simulated by Debug (lib/debug.js) aren't in the registry: their settings change nothing. */
const simulatedCube = (id) => debug.simulatedTarget(id);

/** A cube's name, finish or sound, from the window. */
function configureCube(id, patch) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const clean = {
    ...(typeof p.name === 'string' && p.name.trim() ? { name: p.name.trim().slice(0, 24) } : {}),
    ...(FINISHES.includes(p.finish) ? { finish: p.finish } : {}),
    ...(typeof p.sound === 'boolean' ? { sound: p.sound } : {}),
    ...(p.named === true ? { named: true } : {}),
  };
  // Debug's own cubes take the change on screen only: the registry never hears of them.
  if (simulatedCube(id)) { debugEdits[id] = { ...debugEdits[id], ...clean }; log(`debug: ${id} shows ${JSON.stringify(clean)}`); publish(); return true; }
  return fleet.configure(String(id), clean);
}

/** Forget a cube, asked first. Not while it is plugged in: it would join again at once. */
async function forgetCube(id) {
  const c = current().cubes.find((x) => x.id === id);
  if (!c) return false;
  const parent = win && !win.isDestroyed() && win.isVisible() ? [win] : [];
  if (c.board) {
    await dialog.showMessageBox(...parent, { type: 'info', buttons: ['OK'], message: `Unplug “${c.name}” first`, detail: 'Plugged in, it would join again at once.' });
    return false;
  }
  const { response } = await dialog.showMessageBox(...parent, {
    type: 'warning', buttons: ['Forget', 'Cancel'], defaultId: 1, cancelId: 1,
    message: `Forget “${c.name}”?`,
    detail: 'TM-ONE stops looking for it, and its sessions go back to no cube. Plug it in again to add it back.',
  });
  if (response !== 0) return false;
  if (simulatedCube(id)) { log(`debug: would forget ${id}`); return true; }
  return fleet.forget(id);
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
  // A session being dragged: the cubes' lights circle, faster on the one under it.
  ipcMain.handle('spin', (_e, on, fast) => fleet.spin(Boolean(on), typeof fast === 'string' ? fast : null));
  // A light on one cube (Try a light, the setup), its sound with it on request; null gives it back.
  ipcMain.handle('preview', (_e, id, state, sound) => {
    const before = previewed;
    previewed = STATES.includes(state) && typeof id === 'string' && id ? { id, state } : null;
    if (before && (!previewed || before.id !== previewed.id)) fleet.preview(before.id, null);
    if (previewed && win && win.isVisible()) fleet.preview(previewed.id, previewed.state);
    if (sound && previewed && SOUNDS[previewed.state]) playSounds({ [previewed.id]: SOUNDS[previewed.state] });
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
  await fleet.close();  // the cubes go back to their white dot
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
/** Before installing TM-ONE on a board that runs something else (lib/cubes.js, update). */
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

/** Writes the firmware this app carries onto a cube (its id) or a board (its key); a quit asked meanwhile happens once it is done. */
async function updateCube(target) {
  if (DEBUG && debug.offersFirmware(simulated, target)) { playFlash(); return; }
  if (DEBUG && debug.simulatedTarget(target)) { log(`debug: would write the firmware on ${target}`); return; }
  await fleet.update(target);
  if (quitAfterFlash) app.quit();
}

/** A cube out of reach for a while: the sessions on it go back to Untracked Sessions. */
const absence = new Absence();
function dropAbsent() {
  if (!hub || !fleet) return;
  const gone = absence.check(fleet.status.cubes || []);
  if (!gone.length) return;
  for (const x of hub.display().sessions) {
    if (gone.includes(x.cube)) {
      log(`${x.key} off ${x.cube}: out of reach`);
      hub.apply('assign', { key: x.key, cube: null });
    }
  }
}

/** The cubes the hub lights: the registry's, in its order. */
function tellHub() {
  if (hub) hub.apply('cubes', { ids: fleet.ids });
}

/** A legacy cube, updated, told its id: its sessions and its mode follow it. */
function followRenamed({ from, to }) {
  if (!hub) return;
  const d = hub.display();
  const keys = d.sessions.filter((x) => x.cube === from).map((x) => x.key);
  const was = (d.cubes || []).find((c) => c.id === from);
  tellHub();
  if (was) hub.apply('cube-mode', { id: to, mode: was.mode });
  if (was && was.magnet) hub.apply('cube-magnet', { id: to, on: true });
  for (const key of keys) hub.apply('assign', { key, cube: to });
}

function startCubes(bundled) {
  const data = app.getPath('userData');
  fleet = new Fleet({
    registryFile: path.join(data, 'cubes.json'), pairingFile: path.join(data, 'cube.json'),
    bundled, confirm: confirmInstall, log: (line) => log(line),
  });
  fleet.on('change', dropAbsent);  // before publish, which carries the countdown it starts
  fleet.on('change', publish);
  setInterval(dropAbsent, 1000).unref();  // on time with the countdown the window shows
  fleet.on('registry', tellHub);
  fleet.on('renamed', followRenamed);
  // A cube answering for the first time opens the window on the setup, even at login.
  fleet.on('ready', () => { refreshSetup(); if (status.setup.pending) showWindow(); });
  // A new cube: the window opens on naming it (the window's Add a cube).
  fleet.on('added', (id) => { if (progress.done && fleet.newcomer === id) showWindow(); });
  fleet.on('plugged', (board) => { showWindow(); notify('Cube plugged in', `Detected on ${board.name}.`); });
  fleet.on('unplugged', ({ name, paired }) => notify(`${name} unplugged`, paired ? 'It carries on over Bluetooth.' : 'The app keeps showing it.'));
  fleet.on('offer', announceOffer);
  fleet.on('updated', announceUpdated);
  fleet.start();
}

function announceOffer(o, name = 'your cube') {
  notify(`Update ${name}`, `TM-ONE can update its firmware from ${o.from} to ${o.to}.${o.usb ? '' : ' Plug it in first.'}`, showWindow);
}

function announceUpdated(version, name = 'The cube') {
  notify(`${name} updated`, `Firmware ${version}: it restarts, then connects again.`);
}

// ---------------------------------------------------------------- debug
/** Debug › a box ticked or unticked ("group:option", "group:real" or "reset"): the window and the menu show it, with its notification. */
function simulate(pick) {
  const before = simulated;
  simulated = debug.choose(simulated, pick);
  if (simulated === before) return;
  stopFlash();
  if (pick === 'reset') debugEdits = {};
  log(`debug: ${pick === 'reset' ? 'back to the real status' : pick}`);
  // Being written: played from the start, as Update the Cube would.
  if (simulated.cube === 'flashing') { playFlash(); return; }
  publish();
  const s = current();
  if (simulated.app !== before.app && simulated.app === 'available') announceUpdate(s.update);
  const first = s.cubes && s.cubes[0];
  if (simulated.cube !== before.cube && first && first.offer && first.offer.action === 'update') announceOffer(first.offer, first.name);
}

/**
 * Update the Cube while Debug shows a firmware to write, played as lib/cubes.js does it: its progress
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
    const first = current().cubes[0];
    const to = first && first.flash ? first.flash.to : '';
    simulated = { ...simulated, cube: 'connecting' };  // restarting, then connecting again
    publish();
    announceUpdated(to, first && first.name);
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
  startCubes(bundled);

  ipcMain.handle('status', () => current());
  ipcMain.handle('words', () => ({ labels: LABELS, agents: AGENTS, errors: ERRORS }));
  ipcMain.handle('connect', toolAction(false));
  ipcMain.handle('disconnect', toolAction(true));
  ipcMain.handle('retry-link', (_e, target) => retryLink(target));
  ipcMain.handle('update-cube', (_e, target) => { updateCube(String(target || '')); });
  ipcMain.handle('configure-cube', (_e, id, patch) => configureCube(String(id), patch));
  ipcMain.handle('forget-cube', (_e, id) => forgetCube(String(id)));
  ipcMain.handle('open-update', openUpdate);
  ipcMain.handle('check-updates', checkForUpdates);
  ipcMain.handle('uninstall', () => { uninstall(); });
  ipcMain.handle('debug', () => (DEBUG ? { groups: debug.GROUPS } : null));
  ipcMain.handle('simulate', (_e, pick) => { if (DEBUG) simulate(String(pick)); });
  hubActions();
  setupActions();

  hub = localHub.run({
    log: (line) => log(line),
    onState(display) { status.display = display; fleet.show(display); publish(); },
    onSound: (_sound, sounds) => playSounds(sounds),
    onStatus(up, message) {
      if (up !== status.hub || message !== status.hubError) log(up ? 'hub listening on localhost:4747' : `hub not listening: ${message}`);
      status.hub = up;
      status.hubError = message;
      publish();
    },
  });
  tellHub();
  status.display = hub.display();
  fleet.show(status.display);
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
    if (fleet && fleet.flashing) {
      e.preventDefault();
      if (!quitAfterFlash) notify('Updating the cube', 'TM-ONE quits as soon as the update is written.');
      quitAfterFlash = true;
      return;
    }
    quitting = true;
    // Say goodbye to the cube before leaving: otherwise it would show the last state for 30 s.
    if (!released && fleet && fleet.ready) {
      e.preventDefault();
      released = true;
      fleet.close().finally(() => app.quit());
    }
  });
  // Ctrl-C in `npm start`, `kill`, a closed terminal: Node would exit at once, without
  // before-quit, and the cube would stay lit for 30 s. Quit properly instead.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => app.quit());
  // After the goodbye (a cube over Bluetooth hears it too): otherwise the app never exits (lib/bluetooth.js, shutdown).
  app.on('will-quit', () => { if (fleet) fleet.shutdown(); });
  app.on('window-all-closed', () => { /* stay in the menu bar */ });
  app.whenReady().then(start);
}
