'use strict';
// The only bridge between the window and the app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tmOne', {
  status: () => ipcRenderer.invoke('status'),
  connect: (id) => ipcRenderer.invoke('connect', id),
  disconnect: (id) => ipcRenderer.invoke('disconnect', id),
  retryLink: () => ipcRenderer.invoke('retry-link'),
  // The cube's settings, kept by the local hub. Each returns the new display, or null.
  setMode: (mode) => ipcRenderer.invoke('mode', mode),
  track: (key, track) => ipcRenderer.invoke('track', key, track),
  rule: (cwd, ignore) => ipcRenderer.invoke('rule', cwd, ignore),
  test: (state, session) => ipcRenderer.invoke('test', state, session),
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s)),
  onSound: (fn) => ipcRenderer.on('sound', (_e, sound) => fn(sound)),
});
