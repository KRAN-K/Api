// One-tap Google sign-in: Play services on Android, chrome.identity in the extension, system browser on Windows.
(function (g) {
  const { Platform: P, Sync } = g;
  const cfg = () => g.GOOGLE || {};
  const notSetUp = 'Google sign-in is not set up in this build yet. See “Google sync setup” in the README.';

  async function email(token) {
    try {
      const r = await P.http({ url: 'https://www.googleapis.com/oauth2/v3/userinfo', headers: { Authorization: 'Bearer ' + token } });
      return JSON.parse(r.body).email || '';
    } catch { return ''; } // only used for display
  }

  async function extensionToken(interactive, scopes) {
    const r = await g.chrome.identity.getAuthToken(scopes ? { interactive, scopes } : { interactive });
    if (!r?.token) throw new Error('Google sign-in was cancelled');
    return r.token;
  }

  async function signIn() {
    if (P.kind === 'android') {
      const token = await P.google.token(true);
      return { account: { via: 'android', email: await email(token) }, token };
    }
    if (P.kind === 'extension') {
      if (!cfg().extensionClientId) throw new Error(notSetUp);
      const token = await extensionToken(true);
      return { account: { via: 'extension', email: await email(token) }, token };
    }
    if (P.kind === 'windows') {
      const { desktopClientId: clientId, desktopClientSecret: clientSecret } = cfg();
      if (!clientId) throw new Error(notSetUp);
      const r = await g.desktop.googleSignIn(clientId, clientSecret);
      const account = { via: 'desktop', clientId, clientSecret, refreshToken: r.refreshToken, email: r.email };
      return { account, token: await Sync.accessToken(P.http, account) };
    }
    throw new Error(notSetUp);
  }

  // Extra read-only access to Google Cloud, asked for only when you press the button.
  const CLOUD = 'https://www.googleapis.com/auth/cloud-platform.read-only';
  async function cloudToken() {
    if (P.kind === 'android') return P.google.cloudToken();
    if (P.kind === 'extension' && cfg().extensionClientId) return extensionToken(true, [CLOUD]);
    if (P.kind === 'windows' && cfg().desktopClientId) {
      const { desktopClientId: clientId, desktopClientSecret: clientSecret } = cfg();
      const r = await g.desktop.googleSignIn(clientId, clientSecret, CLOUD);
      return Sync.accessToken(P.http, { clientId, clientSecret, refreshToken: r.refreshToken });
    }
    throw new Error(notSetUp);
  }

  // A fresh access token for a saved account, without showing anything.
  async function token(account) {
    if (account.via === 'android') return P.google.token(false);
    if (account.via === 'extension') return extensionToken(false);
    return Sync.accessToken(P.http, account);
  }

  async function signOut(account) {
    try {
      if (account.via === 'extension') await g.chrome.identity.clearAllCachedAuthTokens();
    } catch { /* signing out locally is enough */ }
  }

  g.Google = { signIn, token, cloudToken, signOut };
})(globalThis);
