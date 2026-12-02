'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('companionApi', {
  onState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('companion:state', listener);
    return () => ipcRenderer.removeListener('companion:state', listener);
  },
  setMode: (mode) => ipcRenderer.send('companion:set-mode', mode),
  toggleDemo: () => ipcRenderer.send('companion:toggle-demo'),
  nudgeOffset: (dx, dy) => ipcRenderer.send('companion:nudge-offset', { dx, dy }),
  hideHud: () => ipcRenderer.send('companion:hide-hud'),
});
