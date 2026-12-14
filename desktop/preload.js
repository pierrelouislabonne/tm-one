'use strict';
// The only bridge between the window and the app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tmOne', {
  platform: process.platform,  // 'darwin': no title bar, the traffic lights sit in the sidebar
  status: () => ipcRenderer.invoke('status'),  // with each cube's `connection` and `summary`: what to say about them (lib/view.js)
  words: () => ipcRenderer.invoke('words'),  // { labels, agents, errors }: names of the states, agents and errors (src/states.js)
  connect: (id) => ipcRenderer.invoke('connect', id),
  disconnect: (id) => ipcRenderer.invoke('disconnect', id),
  retryLink: (target) => ipcRenderer.invoke('retry-link', target),  // a cube's id or a board's key; none: every cube nearby
  updateCube: (target) => ipcRenderer.invoke('update-cube', target),  // writes the firmware the app carries (asks first on a bare board)
  // The cubes (lib/cubes.js): a cube's name, finish or sound ({ name, finish, sound, named }), forgetting one (asks first).
  configureCube: (id, patch) => ipcRenderer.invoke('configure-cube', id, patch),
  forgetCube: (id) => ipcRenderer.invoke('forget-cube', id),
  openUpdate: () => ipcRenderer.invoke('open-update'),  // downloads the newer release's .dmg
  checkUpdates: () => ipcRenderer.invoke('check-updates'),  // { update } or { error }
  uninstall: () => ipcRenderer.invoke('uninstall'),  // asks first, in a native dialog
  // The settings kept by the local hub. Each returns the new display, or null.
  setMode: (mode) => ipcRenderer.invoke('mode', mode),
  cubeMagnet: (id, on) => ipcRenderer.invoke('cube-magnet', id, on),  // a cube's magnet: every new session goes on it
  cubeMode: (id, mode) => ipcRenderer.invoke('cube-mode', id, mode),  // one cube's: priority or bands
  assign: (key, cube) => ipcRenderer.invoke('assign', key, cube),  // a session on a cube (its id), or on none (null)
  sessionMenu: (key) => ipcRenderer.invoke('session-menu', key),  // a native menu: its cube, ignore its project, or follow it again
  focusSession: (key) => ipcRenderer.invoke('focus-session', key),  // its tab or app forward: false when it can't be found
  // The first-run setup: its progress ({ done, cube }), the light it puts on the cube, open at login.
  saveSetup: (patch) => ipcRenderer.invoke('setup', patch),
  preview: (id, state, sound) => ipcRenderer.invoke('preview', id, state, sound),  // a light on one cube; null gives it back
  spin: (on, fast) => ipcRenderer.invoke('spin', on, fast),  // while a session is dragged; fast: the cube under it
  setLogin: (on) => ipcRenderer.invoke('login', on),
  // Debug (lib/debug.js), from a clone: its groups (null when off), and a box ticked or unticked.
  debug: () => ipcRenderer.invoke('debug'),
  simulate: (pick) => ipcRenderer.invoke('simulate', pick),
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s)),
  onSound: (fn) => ipcRenderer.on('sound', (_e, sound) => fn(sound)),
  onOpenSettings: (fn) => ipcRenderer.on('open-settings', () => fn()),
  onOpenPane: (fn) => ipcRenderer.on('open-pane', (_e, pane) => fn(pane)),
});
