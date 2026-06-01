const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  loadData:   ()      => ipcRenderer.invoke('data:load'),
  saveData:   (store) => ipcRenderer.invoke('data:save', store),
  getVersion: ()      => ipcRenderer.invoke('app:getVersion'),

  onUpdateAvailable: (cb) => ipcRenderer.on('update:available', (_e, info) => cb(info)),
  onUpdateProgress:  (cb) => ipcRenderer.on('update:progress',  (_e, data) => cb(data)),
  onUpdateReady:     (cb) => ipcRenderer.on('update:ready',     () => cb()),
  downloadUpdate:    ()   => ipcRenderer.invoke('update:download'),
  installUpdate:     ()   => ipcRenderer.invoke('update:install'),
});
