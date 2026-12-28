const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  http: (req) => ipcRenderer.invoke('http', req),
  openExternal: (url) => ipcRenderer.invoke('open', url),
  isPortable: () => ipcRenderer.invoke('portable'),
  installUpdate: () => ipcRenderer.invoke('install-update')
});
