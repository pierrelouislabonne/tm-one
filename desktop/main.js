'use strict';
/**
 * TM-ONE desktop app.
 *
 * Lives in the menu bar (the system tray on Windows and Linux), and:
 *   - opens its window when the cube is plugged in (USB, Espressif vendor id),
 *   - sends it the display over USB serial, once its firmware has answered,
 *   - finds Claude Code and Codex on this computer and connects them in one click,
 *   - runs the local hub, which every hook talks to, and shows the cube: the only place it is shown,
 *   - walks through a first-run setup: plug the cube in, connect the agents, try it,
 *   - uninstalls TM-ONE from the computer, from its menu.
 *
 *   cd desktop && npm install && npm start
 */
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const installer = require('./lib/core').load('hooks/installer');
const usb = require('./lib/usb');
const localHub = require('./lib/hub');
const agents = require('./lib/agents');
const icon = require('./lib/icon');
const setup = require('./lib/setup');
const journal = require('./lib/log');
const updates = require('./lib/updates');
const { Link } = require('./lib/link');

const LABELS = { idle: 'Idle', thinking: 'Thinking', waiting: 'Waiting', done: 'Done' };
const REFRESH_AGENTS = 5000;
const STATES = ['idle', 'thinking', 'waiting', 'done'];
const SOUNDS = { waiting: 'chime', done: 'ding' };

const status = {
  cube: null,          // { path, name, named, vendorId, productId } or null
  usbError: null,
  link: { state: 'off' },  // the USB serial link: off | connecting | ready | no-firmware | incompatible | error
  hub: false,          // the local hub listens on localhost:4747
  hubError: null,      // why it doesn't, when it doesn't
  display: null,       // GET /api/state
  tools: [],           // agents.detect()
  running: {},         // { claude: n, codex: n }
  setup: null,         // { done, cube, pending: 'all' | 'cube' | null }, see lib/setup.js
  login: null,         // { packaged, on }: open at login
  update: null,        // { version, page, download }: a newer release on GitHub, see lib/updates.js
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

function refreshSetup() {
  status.setup = { ...progress, pending: setup.pending(progress, status.link.state === 'ready') };
}

const link = new Link({
  onStatus(s) {
    log(`cube link: ${s.state}${s.version ? `, firmware ${s.version}` : ''}${s.message ? `: ${s.message}` : ''}`);
    status.link = s;
    refreshSetup();
    // A cube answering for the first time opens the window on the setup, even at login.
    if (s.state === 'ready' && status.setup.pending) showWindow();
    publish();
  },
});

function cubeLabel() {
  if (!status.cube) return 'No cube plugged in';
  const { state, version } = status.link;
  if (state === 'ready') return `Cube connected · firmware ${version}`;
  if (state === 'no-firmware') return `Board plugged in · no TM-ONE firmware`;
  if (state === 'incompatible') {
    return status.link.update === 'app' ? `Cube firmware ${version} · needs a newer TM-ONE` : `Cube firmware ${version} too old · flash it again`;
  }
  if (state === 'error') return 'Cube plugged in · port unavailable';
  return `Cube plugged in · ${status.cube.name}`;
}

// ---------------------------------------------------------------- menu bar
const images = {};
function trayImage(state) {
  if (!images[state]) {
    const img = nativeImage.createFromBuffer(icon.cubePng(state), { scaleFactor: 2 });
    if (icon.isTemplate(state)) img.setTemplateImage(true);
    images[state] = img;
  }
  return images[state];
}

function updateTray() {
  if (!tray) return;
  const state = (status.display && status.display.global) || 'idle';
  const active = status.display ? status.display.sessions.filter((s) => s.tracked && s.state !== 'idle').length : 0;
  tray.setImage(trayImage(state));
  tray.setToolTip(`TM-ONE · ${LABELS[state]}${status.cube ? '' : ' · no cube plugged in'}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: cubeLabel(), enabled: false },
    ...(status.cube && ['no-firmware', 'incompatible', 'error'].includes(status.link.state) ? [{ label: 'Connect to the cube again', click: retryLink }] : []),
    { label: status.hub ? `${LABELS[state]}${active ? ` · ${active} active session${active > 1 ? 's' : ''}` : ''}` : status.hubError ? 'Not receiving events' : 'Starting…', enabled: false },
    { type: 'separator' },
    ...(status.update ? [{ label: `Download TM-ONE ${status.update.version}…`, click: openUpdate }] : []),
    { label: 'Open TM-ONE', click: showWindow },
    { label: 'Set up TM-ONE…', click: openSetup },
    { type: 'separator' },
    {
      label: status.login.packaged ? 'Launch at login' : 'Launch at login (packaged app only)',
      type: 'checkbox',
      checked: status.login.on,
      enabled: status.login.packaged,
      click: (item) => setLogin(item.checked),
    },
    { type: 'separator' },
    ...(app.isPackaged ? [{ label: 'Check for updates…', click: checkForUpdates }] : []),
    { label: 'Uninstall TM-ONE…', click: uninstall },
    { label: 'Quit TM-ONE', role: 'quit' },
  ]));
}

// ---------------------------------------------------------------- window
function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 880,
    minWidth: 720,
    minHeight: 560,
    show: false,
    title: 'TM-ONE',
    backgroundColor: '#E9E7E1',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  // Closing hides: the app stays in the menu bar.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  // The setup's light only lasts while someone looks at it.
  win.on('hide', () => link.preview(null));
  win.on('show', () => link.preview(previewed));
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

function openSetup() {
  showWindow();
  win.webContents.send('open-setup');
}

let lastSent = '';
function publish() {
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

/** Settings and test signals from the window, applied by the hub. Returns the new display, or null. */
const TEST_SESSIONS = ['A', 'B', 'C'];
function hubActions() {
  ipcMain.handle('mode', (_e, mode) => hub.apply('mode', { mode }));
  ipcMain.handle('track', (_e, key, track) => hub.apply('track', { key, track: Boolean(track) }));
  ipcMain.handle('rule', (_e, cwd, ignore) => (cwd ? hub.apply('rule', { cwd, ignore: Boolean(ignore) }) : null));
  ipcMain.handle('test', (_e, state, session) => (TEST_SESSIONS.includes(session)
    ? hub.signal({ s: String(state), agent: 'test', session, cwd: `/tests/project-${session.toLowerCase()}` })
    : null));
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

/** Removes TM-ONE from this computer, as `tm-one uninstall` does, then quits. */
async function uninstall() {
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox({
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
  await link.close();  // the cube goes dark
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
  await dialog.showMessageBox({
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

/** Menu bar › Check for updates…: says so when there is nothing new, or when GitHub can't be reached. */
async function checkForUpdates() {
  let update;
  try {
    update = await updates.check({ repo: REPO, current: app.getVersion(), strict: true });
  } catch (e) {
    dialog.showMessageBox({ type: 'warning', buttons: ['OK'], message: 'TM-ONE could not check for updates.', detail: e.message });
    return;
  }
  showUpdate(update);
  if (update) openUpdate();
  else dialog.showMessageBox({ type: 'info', buttons: ['OK'], message: `TM-ONE ${app.getVersion()} is the latest version.` });
}

function retryLink() {
  if (status.cube) link.attach(status.cube.path);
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
  ipcMain.handle('open-update', openUpdate);
  hubActions();
  setupActions();

  usb.watch({
    onChange(cube, before, initial) {
      log(cube ? `board plugged in: ${cube.name} (USB ${cube.vendorId}:${cube.productId})` : 'board unplugged');
      status.cube = cube;
      status.usbError = null;
      if (cube) link.attach(cube.path); else link.detach();
      publish();
      if (cube && !initial) {
        showWindow();
        notify('TM-ONE plugged in', `Cube detected on ${cube.name}.`);
      }
      if (!cube && before && !initial) notify('TM-ONE unplugged', 'The app keeps showing the cube.');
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
  if (!app.getLoginItemSettings().wasOpenedAtLogin || status.setup.pending) showWindow();
  await offerApplicationsFolder();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', (e) => {
    quitting = true;
    // Turn the cube off before leaving: otherwise it would show the last state for 30 s.
    if (!released && link.ready) {
      e.preventDefault();
      released = true;
      link.close().finally(() => app.quit());
    }
  });
  // Ctrl-C in `npm start`, `kill`, a closed terminal: Node would exit at once, without
  // before-quit, and the cube would stay lit for 30 s. Quit properly instead.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => app.quit());
  app.on('window-all-closed', () => { /* stay in the menu bar */ });
  app.whenReady().then(start);
}
