const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  http: (req) => ipcRenderer.invoke('http', req),
  openExternal: (url) => ipcRenderer.invoke('open', url),
  googleSignIn: (id, secret, extra) => ipcRenderer.invoke('google-sign-in', id, secret, extra),
  isPortable: () => ipcRenderer.invoke('portable'),
  installUpdate: () => ipcRenderer.invoke('install-update')
});
