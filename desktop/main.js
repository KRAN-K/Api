const { app, BrowserWindow, ipcMain, shell, net, Menu } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const page = path.join(__dirname, '..', 'app', 'index.html');
const isHttps = (u) => typeof u === 'string' && /^https:\/\//i.test(u);
const trusted = (ev) => ev.senderFrame && ev.senderFrame.url.split('#')[0] === pathToFileURL(page).href;
function handle(name, fn) {
  ipcMain.handle(name, (ev, ...args) => { if (!trusted(ev)) throw new Error('Blocked'); return fn(...args); });
}

handle('http', async (req) => {
  if (!isHttps(req.url)) throw new Error('Only https:// addresses are allowed');
  const res = await net.fetch(req.url, { method: req.method, headers: req.headers, body: req.body || undefined, redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20000) });
  return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() };
});
handle('open', (url) => { if (isHttps(url)) shell.openExternal(url); });
handle('portable', () => !!process.env.PORTABLE_EXECUTABLE_DIR);
handle('install-update', async () => {
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  const found = await autoUpdater.checkForUpdates();
  if (!found) throw new Error('No update found');
  await autoUpdater.downloadUpdate();
  autoUpdater.quitAndInstall();
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]));
    const win = new BrowserWindow({
      width: 900, height: 760, title: 'API Key Vault', autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.loadFile(page);
    app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });
  });
  app.on('window-all-closed', () => app.quit());
}
