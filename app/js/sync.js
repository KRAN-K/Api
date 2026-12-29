// Google sign-in (device flow) and encrypted sync through the app's private Drive folder.
(function (g) {
  const SCOPE = 'openid email https://www.googleapis.com/auth/drive.appdata';
  const NAME = 'apikeyvault.json';
  const form = (o) => new URLSearchParams(o).toString();
  const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const parse = (r) => { try { return JSON.parse(r.body) || {}; } catch { return {}; } };

  async function startLogin(http, clientId) {
    const r = await http({ url: 'https://oauth2.googleapis.com/device/code', method: 'POST', headers: FORM, body: form({ client_id: clientId, scope: SCOPE }) });
    const b = parse(r);
    if (r.status !== 200) throw new Error(b.error_description || b.error || b.error_code || 'Google refused the client ID');
    return b;
  }

  async function finishLogin(http, clientId, clientSecret, dc, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)), cancelled = () => false) {
    let wait = (dc.interval || 5) * 1000;
    const end = Date.now() + (dc.expires_in || 900) * 1000;
    while (Date.now() < end && !cancelled()) {
      await sleep(wait);
      let r;
      try {
        r = await http({ url: 'https://oauth2.googleapis.com/token', method: 'POST', headers: FORM, body: form({ client_id: clientId, client_secret: clientSecret, device_code: dc.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
      } catch { continue; } // network drops while you are in the browser are normal on phones
      const b = parse(r);
      if (r.status === 200) {
        if (b.scope && !b.scope.includes('drive.appdata')) throw new Error('Drive access was not ticked. Sign in again and allow it.');
        let email = '';
        try { email = JSON.parse(atob(b.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || ''; } catch { /* email is cosmetic */ }
        return { refreshToken: b.refresh_token, email };
      }
      if (b.error === 'slow_down') wait += 5000;
      else if (b.error !== 'authorization_pending') throw new Error(b.error_description || b.error || 'Sign-in failed');
    }
    throw new Error(cancelled() ? 'Sign-in cancelled' : 'Sign-in timed out');
  }

  async function accessToken(http, google) {
    const r = await http({ url: 'https://oauth2.googleapis.com/token', method: 'POST', headers: FORM, body: form({ client_id: google.clientId, client_secret: google.clientSecret, refresh_token: google.refreshToken, grant_type: 'refresh_token' }) });
    const b = parse(r);
    if (r.status !== 200) throw new Error(b.error === 'invalid_grant' ? 'Google sign-in expired. Sign out and sign in again in Settings.' : b.error_description || 'Google sign-in failed');
    return b.access_token;
  }

  const FILES = `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&orderBy=createdTime&q=${encodeURIComponent(`name='${NAME}'`)}&fields=files(id)`;

  // Returns the first uploaded vault in this Google account, or null. Used on a new device.
  async function peek(http, token) {
    const headers = { Authorization: 'Bearer ' + token };
    const get = async (url) => {
      const r = await http({ url, headers });
      if (r.status >= 300) throw new Error('Google Drive: ' + (parse(r).error?.message || 'HTTP ' + r.status));
      return r;
    };
    for (const f of parse(await get(FILES)).files || []) {
      const r = await get(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`);
      if (r.body) return parse(r);
    }
    return null;
  }

  // "Log in with Google" (opt-in): the vault password kept in the app's hidden Drive folder.
  const UNLOCK = 'unlock.json';
  async function unlockFiles(http, token) {
    const call = async (req) => {
      const r = await http({ ...req, headers: { Authorization: 'Bearer ' + token, ...(req.headers || {}) } });
      if (r.status >= 300) throw new Error('Google Drive: ' + (parse(r).error?.message || 'HTTP ' + r.status));
      return r;
    };
    const q = encodeURIComponent(`name='${UNLOCK}'`);
    const files = parse(await call({ url: `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id)` })).files || [];
    return { call, files };
  }

  async function getUnlock(http, token) {
    const { call, files } = await unlockFiles(http, token);
    for (const f of files) {
      const r = await call({ url: `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media` });
      const secret = parse(r).secret;
      if (secret) return secret;
    }
    return null;
  }

  async function setUnlock(http, token, secret) {
    const { call, files } = await unlockFiles(http, token);
    if (secret === null) {
      for (const f of files) await call({ url: `https://www.googleapis.com/drive/v3/files/${f.id}`, method: 'DELETE' });
      return;
    }
    let id = files[0]?.id;
    if (!id) id = parse(await call({ url: 'https://www.googleapis.com/drive/v3/files', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: UNLOCK, parents: ['appDataFolder'] }) })).id;
    await call({ url: `https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret }) });
  }

  // Downloads every remote copy, merges with local, uploads the result. Returns merged entries.
  async function sync({ http, token, password, session, entries }) {
    const auth = { Authorization: 'Bearer ' + token };
    const call = async (req) => {
      const r = await http({ ...req, headers: { ...auth, ...(req.headers || {}) } });
      if (r.status >= 300) throw new Error('Google Drive: ' + (parse(r).error?.message || 'HTTP ' + r.status));
      return r;
    };
    const files = parse(await call({ url: FILES })).files || [];
    let merged = entries;
    let cache = session;
    for (const f of files) {
      const res = await call({ url: `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media` });
      if (!res.body) continue; // created but never uploaded (interrupted first sync)
      let opened;
      try { opened = await g.Vault.open(password, parse(res), cache); }
      catch (e) { throw new Error(e.message === 'Wrong master password' ? 'The synced vault uses a different master password or PIN. Use the same one on every device.' : e.message); }
      cache = opened.session;
      merged = g.Vault.merge(merged, opened.value.entries);
    }
    const body = JSON.stringify(await g.Vault.seal(session, { entries: merged }));
    let id = files[0]?.id;
    if (!id) id = parse(await call({ url: 'https://www.googleapis.com/drive/v3/files', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: NAME, parents: ['appDataFolder'] }) })).id;
    await call({ url: `https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
    return merged;
  }

  g.Sync = { startLogin, finishLogin, accessToken, peek, getUnlock, setUnlock, sync };
})(globalThis);
