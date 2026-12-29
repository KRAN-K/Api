const { app, BrowserWindow, ipcMain, shell, net, Menu } = require('electron');
const path = require('path');
const crypto = require('crypto');
const nodeHttp = require('http');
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
// Google's flow for desktop apps: system browser, reply on a local port, protected with PKCE.
let pendingSignIn;
handle('google-sign-in', (clientId, clientSecret, extra) => {
  // Only the one extra read-only scope is ever accepted from the page.
  const cloud = extra === 'https://www.googleapis.com/auth/cloud-platform.read-only' ? ' ' + extra : '';
  pendingSignIn?.(new Error('Sign-in restarted'));
  return new Promise((resolve, reject) => {
    const verifier = crypto.randomBytes(48).toString('base64url');
    const state = crypto.randomBytes(16).toString('base64url');
    let redirect, timer;
    const server = nodeHttp.createServer(async (req, res) => {
      const q = new URL(req.url, 'http://127.0.0.1').searchParams;
      if (q.get('state') !== state) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<p>You can close this tab and go back to API Key Vault.</p>');
      try {
        if (!q.get('code')) throw new Error('Google sign-in was cancelled');
        const r = await net.fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: q.get('code'), code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }).toString() });
        const b = await r.json();
        if (!r.ok || !b.refresh_token) throw new Error(b.error_description || 'Google sign-in failed');
        if (b.scope && !b.scope.includes(cloud ? 'cloud-platform' : 'drive.appdata')) throw new Error('Access was not ticked. Sign in again and allow it.');
        const claims = b.id_token ? JSON.parse(Buffer.from(b.id_token.split('.')[1], 'base64url')) : {};
        done(null, { refreshToken: b.refresh_token, email: claims.email || '' });
      } catch (e) { done(e); }
    });
    function done(err, value) {
      clearTimeout(timer); server.close(); pendingSignIn = null;
      err ? reject(err) : resolve(value);
    }
    pendingSignIn = done;
    server.on('error', done);
    server.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${server.address().port}`;
      timer = setTimeout(() => done(new Error('Sign-in timed out')), 180000);
      shell.openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code',
        scope: 'openid email https://www.googleapis.com/auth/drive.appdata' + cloud, state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account consent' }));
    });
  });
});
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
