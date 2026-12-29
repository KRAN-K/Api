// One interface over the three shells: Chrome extension, Electron (Windows) and Android WebView.
(function (g) {
  const isExt = !!(g.chrome && g.chrome.runtime && g.chrome.runtime.id);
  const desk = g.desktop;
  const droid = g.AndroidBridge;
  const kind = desk ? 'windows' : droid ? 'android' : isExt ? 'extension' : 'web';

  const pending = new Map();
  let seq = 0;
  g.__androidReply = (id, json) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    const r = JSON.parse(json);
    r.error ? p.reject(new Error(r.error)) : p.resolve(r);
  };

  // Calls a native Android method that answers later through __androidReply.
  const ask = (start) => new Promise((resolve, reject) => {
    const id = String(++seq);
    pending.set(id, { resolve, reject });
    start(id);
  });

  // Fingerprint / face unlock exists only in the Android app.
  const bio = {
    status: () => (droid ? droid.bioStatus() : 'unsupported'),
    enabled: () => !!droid && droid.bioEnabled(),
    enable: (secret) => ask((id) => droid.bioEnable(id, secret)),
    unlock: async () => (await ask((id) => droid.bioUnlock(id))).secret,
    disable: () => droid && droid.bioDisable()
  };

  const google = {
    token: async (interactive) => (await ask((id) => droid.googleToken(id, interactive))).token,
    cloudToken: async () => (await ask((id) => droid.googleCloudToken(id))).token
  };

  async function http(req) {
    if (!/^https:\/\//i.test(req.url)) throw new Error('Only https:// addresses are allowed');
    const r = { url: req.url, method: req.method || 'GET', headers: req.headers || {}, body: req.body || null };
    if (desk) return desk.http(r);
    if (droid) {
      // Android's HTTP client cannot send PATCH; Google accepts an override header instead.
      if (r.method === 'PATCH') { r.method = 'POST'; r.headers = { ...r.headers, 'X-HTTP-Method-Override': 'PATCH' }; }
      return ask((id) => droid.http(id, JSON.stringify(r)));
    }
    const res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body || undefined, redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20000) });
    const headers = {};
    res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    return { status: res.status, headers, body: await res.text() };
  }

  const store = {
    async get(k) {
      if (isExt) return (await g.chrome.storage.local.get(k))[k] ?? null;
      const v = g.localStorage.getItem(k);
      return v ? JSON.parse(v) : null;
    },
    async set(k, v) {
      if (isExt) return g.chrome.storage.local.set({ [k]: v });
      g.localStorage.setItem(k, JSON.stringify(v));
    },
    async remove(k) {
      if (isExt) return g.chrome.storage.local.remove(k);
      g.localStorage.removeItem(k);
    }
  };

  function openUrl(url) {
    if (!/^https:\/\//i.test(url)) return;
    if (desk) desk.openExternal(url);
    else if (droid) droid.openExternal(url);
    else g.open(url, '_blank', 'noopener');
  }

  async function copy(text) {
    if (droid) droid.copy(text);
    else await g.navigator.clipboard.writeText(text);
  }

  // Extension only: ask for access to a custom provider's host the first time it is used.
  async function allowHost(url) {
    if (!isExt || !g.chrome.permissions) return true;
    return g.chrome.permissions.request({ origins: [new URL(url).origin + '/*'] });
  }

  g.Platform = { kind, http, store, openUrl, copy, allowHost, bio, google };
})(globalThis);
