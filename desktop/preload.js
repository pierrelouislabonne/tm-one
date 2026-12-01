'use strict';
// The only bridge between the window and the app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tmOne', {
  status: () => ipcRenderer.invoke('status'),
  connect: (id) => ipcRenderer.invoke('connect', id),
  disconnect: (id) => ipcRenderer.invoke('disconnect', id),
  retryLink: () => ipcRenderer.invoke('retry-link'),
  openUpdate: () => ipcRenderer.invoke('open-update'),  // downloads the newer release's .dmg
  checkUpdates: () => ipcRenderer.invoke('check-updates'),  // { update } or { error }
  uninstall: () => ipcRenderer.invoke('uninstall'),  // asks first, in a native dialog
  // The cube's settings, kept by the local hub. Each returns the new display, or null.
  setMode: (mode) => ipcRenderer.invoke('mode', mode),
  track: (key, track) => ipcRenderer.invoke('track', key, track),
  rule: (cwd, ignore) => ipcRenderer.invoke('rule', cwd, ignore),
  test: (state, session) => ipcRenderer.invoke('test', state, session),
  // The first-run setup: its progress ({ done, cube }), the light it puts on the cube, open at login.
  saveSetup: (patch) => ipcRenderer.invoke('setup', patch),
  preview: (state, sound) => ipcRenderer.invoke('preview', state, sound),
  setLogin: (on) => ipcRenderer.invoke('login', on),
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s)),
  onSound: (fn) => ipcRenderer.on('sound', (_e, sound) => fn(sound)),
  onOpenSettings: (fn) => ipcRenderer.on('open-settings', () => fn()),
});
