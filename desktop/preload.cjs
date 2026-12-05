'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lpm', {
  isElectron: true,
  electron: process.versions.electron,
  node: process.versions.node,
  openPanel: (tab) => ipcRenderer.send('lpm:open-panel', tab || null),
  closePanel: () => ipcRenderer.send('lpm:close-panel'),
  minimizePanel: () => ipcRenderer.send('lpm:minimize-panel'),
  togglePin: () => ipcRenderer.invoke('lpm:toggle-pin'),
  getState: () => ipcRenderer.invoke('lpm:get-state'),
  setPanelSize: (preset) => ipcRenderer.invoke('lpm:set-panel-size', preset),
  openStore: () => ipcRenderer.invoke('lpm:open-store'),
  showPet: () => ipcRenderer.send('lpm:show-pet'),
  hidePet: () => ipcRenderer.send('lpm:hide-pet'),
  setAutostart: (enabled) => ipcRenderer.invoke('lpm:autostart', Boolean(enabled)),
  createShortcut: () => ipcRenderer.invoke('lpm:create-shortcut'),
  quit: () => ipcRenderer.send('lpm:quit'),
  onAction: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('lpm:action', (_event, action) => callback(action));
  },
});
