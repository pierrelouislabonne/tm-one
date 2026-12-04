'use strict';
// The only bridge between the window and the app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tmOne', {
  platform: process.platform,  // 'darwin': no title bar, the traffic lights sit in the sidebar
  status: () => ipcRenderer.invoke('status'),  // with `connection`: what to say about the cube (lib/view.js)
  words: () => ipcRenderer.invoke('words'),  // { labels, agents, errors }: names of the states, agents and errors (src/states.js)
  connect: (id) => ipcRenderer.invoke('connect', id),
  disconnect: (id) => ipcRenderer.invoke('disconnect', id),
  retryLink: () => ipcRenderer.invoke('retry-link'),
  updateCube: () => ipcRenderer.invoke('update-cube'),  // writes the firmware the app carries (asks first on a bare board)
  openUpdate: () => ipcRenderer.invoke('open-update'),  // downloads the newer release's .dmg
  checkUpdates: () => ipcRenderer.invoke('check-updates'),  // { update } or { error }
  uninstall: () => ipcRenderer.invoke('uninstall'),  // asks first, in a native dialog
  // The cube's settings, kept by the local hub. Each returns the new display, or null.
  setMode: (mode) => ipcRenderer.invoke('mode', mode),
  track: (key, track) => ipcRenderer.invoke('track', key, track),
  sessionMenu: (key) => ipcRenderer.invoke('session-menu', key),  // a native menu: ignore its project, or follow it again
  focusSession: (key) => ipcRenderer.invoke('focus-session', key),  // its tab or app forward: false when it can't be found
  // The first-run setup: its progress ({ done, cube }), the light it puts on the cube, open at login.
  saveSetup: (patch) => ipcRenderer.invoke('setup', patch),
  preview: (state, sound) => ipcRenderer.invoke('preview', state, sound),
  setLogin: (on) => ipcRenderer.invoke('login', on),
  // Debug (lib/debug.js), from a clone: its groups (null when off), and a box ticked or unticked.
  debug: () => ipcRenderer.invoke('debug'),
  simulate: (pick) => ipcRenderer.invoke('simulate', pick),
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s)),
  onSound: (fn) => ipcRenderer.on('sound', (_e, sound) => fn(sound)),
  onOpenSettings: (fn) => ipcRenderer.on('open-settings', () => fn()),
});
