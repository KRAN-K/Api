(() => {
  const { Platform: P, Vault, Providers, Sync, Updater } = globalThis;
  const $ = (s) => document.querySelector(s);
  const view = $('#view');
  const VKEY = 'vault';
  const LOCK_MS = 10 * 60 * 1000;
  let session = null, password = null, data = null, idleTimer, syncTimer, epoch = 0, cancelLogin = false;

  // Elements are built with textContent only, so provider replies can never inject markup.
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v);
    }
    el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
    return el;
  }
  const field = (label, el) => h('label', {}, label, el);
  const say = (t) => { $('#status').textContent = t || ''; };
  const show = (...nodes) => view.replaceChildren(...nodes);
  const live = () => data.entries.filter((e) => !e.deleted);
  const mask = (k) => (k.length > 10 ? k.slice(0, 4) + '••••••••' + k.slice(-4) : '••••••••');

  let saving = Promise.resolve();
  function save(andSync = true) {
    if (!session) return saving;
    const s = session, snapshot = JSON.parse(JSON.stringify(data));
    saving = saving.catch(() => {}).then(async () => P.store.set(VKEY, await Vault.seal(s, snapshot)));
    if (andSync && data.google?.refreshToken) { clearTimeout(syncTimer); syncTimer = setTimeout(() => doSync(true), 3000); }
    return saving;
  }

  async function lockScreen() {
    const exists = !!(await P.store.get(VKEY));
    $('#nav').hidden = true;
    const p1 = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const p2 = h('input', { type: 'password', autocomplete: 'new-password', required: !exists });
    const form = h('form', { className: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      say('Working…');
      try {
        if (exists) {
          const o = await Vault.open(p1.value, await P.store.get(VKEY));
          session = o.session; data = o.value;
          password = p1.value;
        } else {
          if (p1.value.length < 8) throw new Error('Use at least 8 characters');
          if (p1.value !== p2.value) throw new Error('The passwords do not match');
          session = await Vault.createSession(p1.value); data = { entries: [] };
          password = p1.value;
          await save(false);
        }
        say('');
        $('#nav').hidden = false;
        bump(); home();
        if (data.google?.refreshToken) doSync(true);
      } catch (e) { say(e.message); }
    } },
      h('h2', {}, exists ? 'Unlock your vault' : 'Create a master password'),
      exists ? null : h('p', { className: 'muted' }, 'It encrypts your keys here and in Google Drive. It cannot be recovered. Use the same one on every device.'),
      field('Master password', p1),
      exists ? null : field('Repeat it', p2),
      h('button', { className: 'primary' }, exists ? 'Unlock' : 'Create vault'));
    show(form);
    p1.focus();
  }

  function lock() {
    epoch++; cancelLogin = true;
    clearTimeout(syncTimer); clearTimeout(idleTimer);
    session = password = data = null;
    say(''); lockScreen();
  }
  function bump() { clearTimeout(idleTimer); if (session) idleTimer = setTimeout(lock, LOCK_MS); }
  ['click', 'keydown', 'touchstart'].forEach((e) => document.addEventListener(e, bump, { passive: true }));

  function card(e) {
    const c = e.lastCheck;
    const p = Providers.list[e.provider] || Providers.list.custom;
    const keyEl = h('div', { className: 'key' }, mask(e.key));
    const reveal = h('button', { onclick: () => { const hidden = reveal.textContent === 'Show'; keyEl.textContent = hidden ? e.key : mask(e.key); reveal.textContent = hidden ? 'Hide' : 'Show'; } }, 'Show');
    return h('div', { className: 'card' },
      h('div', { className: 'spread' }, h('h3', {}, e.label || p.name), h('span', { className: 'pill ' + (c?.status || 'untested') }, c?.status || 'untested')),
      h('div', { className: 'muted' }, p.name + (e.expires ? ' · expires ' + e.expires + (e.expires < new Date().toISOString().slice(0, 10) ? ' (PAST)' : '') : '')),
      keyEl,
      h('div', { className: 'row' },
        h('button', { onclick: async () => { await P.copy(e.key); say('Copied. Cleared after 30 seconds if the app is still in front.'); setTimeout(() => P.copy(' ').catch(() => {}), 30000); } }, 'Copy'),
        reveal,
        h('button', { onclick: () => test(e, false) }, 'Test'),
        h('button', { title: 'Sends one tiny request to read rate limits. May cost a fraction of a cent.', onclick: () => test(e, true) }, 'Deep check'),
        h('button', { onclick: () => edit(e) }, 'Edit'),
        h('button', { className: 'danger', onclick: () => {
          if (!confirm(`Delete "${e.label || p.name}" on all synced devices?`)) return;
          data.entries = data.entries.map((x) => (x.id === e.id ? Vault.tombstone(x) : x)); save(); home();
        } }, 'Delete')),
      h('details', {},
        h('summary', { className: 'muted' }, c ? `Limits and details · ${c.message} · ${new Date(c.at).toLocaleString()}` : 'Limits and details'),
        c?.rows?.length ? h('table', {}, c.rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))) : h('p', { className: 'muted' }, c ? 'This check returned no limit details.' : 'Not tested yet.'),
        h('p', { className: 'muted' }, p.note),
        e.notes ? h('p', {}, e.notes) : null));
  }

  function home(filter = '') {
    const search = h('input', { type: 'search', placeholder: 'Search by name, provider or note', value: filter });
    const list = h('div', {});
    const draw = () => {
      const q = search.value.toLowerCase();
      const items = live().filter((e) => [e.label, Providers.list[e.provider]?.name, e.notes].join(' ').toLowerCase().includes(q));
      list.replaceChildren(...(items.length ? items.map(card) : [h('p', { className: 'muted' }, live().length ? 'No matches.' : 'No keys yet. Choose “Add key”.')]));
    };
    search.addEventListener('input', draw);
    draw();
    show(h('div', { className: 'card' }, search), list);
  }

  async function test(entry, deep) {
    const at = epoch;
    if (entry.provider === 'custom' && entry.testUrl && !(await P.allowHost(entry.testUrl).catch(() => false))) return say('Permission for that address was declined.');
    say(`Testing ${entry.label || entry.provider}…`);
    const result = await Providers.check(entry, P.http, deep);
    if (at !== epoch) return;
    const cur = data.entries.find((x) => x.id === entry.id);
    if (!cur || cur.deleted || cur.key !== entry.key) return;
    cur.lastCheck = result;
    await save(); say(`${cur.label || cur.provider}: ${result.message}`);
    if (!view.querySelector('form')) home();
  }

  async function testAll() {
    const at = epoch;
    for (const e of live()) { if (at !== epoch) return; await test(e, false); }
    if (at === epoch) say('Finished testing all keys.');
  }

  function edit(entry) {
    const e = entry || { provider: 'openai' };
    const provider = h('select', {}, Object.entries(Providers.list).map(([id, p]) => h('option', { value: id }, p.name)));
    provider.value = e.provider;
    const label = h('input', { value: e.label || '', maxLength: 80 });
    const key = h('input', { type: 'password', value: e.key || '', required: true, autocomplete: 'off', spellcheck: false });
    const expires = h('input', { type: 'date', value: e.expires || '' });
    const notes = h('textarea', { value: e.notes || '', rows: 3 });
    const testUrl = h('input', { type: 'url', value: e.testUrl || '', placeholder: 'https://api.example.com/v1/me' });
    const header = h('input', { value: e.header || 'Authorization' });
    const prefix = h('input', { value: e.prefix ?? 'Bearer ' });
    const custom = h('div', {}, field('Test address', testUrl), field('Header name', header), field('Text before the key', prefix));
    const toggle = () => { custom.hidden = provider.value !== 'custom'; };
    provider.addEventListener('change', toggle); toggle();
    show(h('form', { className: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      const now = Date.now();
      const next = { id: e.id || crypto.randomUUID(), createdAt: e.createdAt || now, updatedAt: now, provider: provider.value, label: label.value.trim(), key: key.value.trim(), expires: expires.value, notes: notes.value.trim(), testUrl: testUrl.value.trim(), header: header.value.trim(), prefix: prefix.value,
        lastCheck: e.key === key.value.trim() && e.provider === provider.value ? e.lastCheck : undefined };
      data.entries = Vault.merge([...data.entries.filter((x) => x.id !== next.id), next], []);
      await save(); home();
    } },
      h('h2', {}, entry ? 'Edit key' : 'Add key'),
      field('Provider', provider), field('Name', label), field('API key', key), custom, field('Expiry date (optional)', expires), field('Notes, plan or limits (optional)', notes),
      h('div', { className: 'row' }, h('button', { className: 'primary' }, 'Save'), h('button', { type: 'button', onclick: () => home() }, 'Cancel'))));
  }

  let syncing = false;
  async function doSync(quiet) {
    if (!data?.google?.refreshToken) { if (!quiet && data) { settings(); say('Sign in with Google first.'); } return; }
    if (syncing) { clearTimeout(syncTimer); syncTimer = setTimeout(() => doSync(true), 5000); return; }
    syncing = true;
    const at = epoch;
    try {
      say('Syncing…');
      const merged = await Sync.sync({ http: P.http, google: data.google, password, session, entries: data.entries });
      if (at !== epoch) return;
      const before = JSON.stringify(data.entries);
      data.entries = Vault.merge(data.entries, merged); // keep edits made while syncing
      await save(false);
      say('Synced ' + new Date().toLocaleTimeString());
      if (before !== JSON.stringify(data.entries) && !view.querySelector('form, textarea')) home();
    } catch (e) { if (at === epoch) say('Sync failed: ' + e.message); }
    finally { syncing = false; }
  }

  function settings() {
    const g = data.google || {};
    const clientId = h('input', { value: g.clientId || '', autocomplete: 'off' });
    const secret = h('input', { type: 'password', value: g.clientSecret || '', autocomplete: 'off' });
    const codeBox = h('div', {});
    const signIn = h('button', { className: 'primary', onclick: async () => {
      const at = epoch;
      signIn.disabled = true; cancelLogin = false;
      try {
        const id = clientId.value.trim(), sec = secret.value.trim();
        if (!id || !sec) throw new Error('Enter the client ID and client secret first');
        const dc = await Sync.startLogin(P.http, id);
        codeBox.replaceChildren(h('p', {}, 'Open the Google page and enter this code:'), h('p', { className: 'code' }, dc.user_code),
          h('button', { onclick: () => P.openUrl(dc.verification_url) }, 'Open ' + dc.verification_url));
        const r = await Sync.finishLogin(P.http, id, sec, dc, undefined, () => cancelLogin || at !== epoch);
        if (at !== epoch) return;
        data.google = { clientId: id, clientSecret: sec, refreshToken: r.refreshToken, email: r.email };
        await save(false); settings(); doSync(false);
      } catch (e) { if (at === epoch) { say(e.message); signIn.disabled = false; } }
    } }, 'Sign in with Google');

    const backup = h('textarea', { rows: 4, placeholder: 'Encrypted backup text appears here, or paste one to import' });
    const updateOut = h('div', {});
    show(
      h('div', { className: 'card' }, h('button', { onclick: () => { cancelLogin = true; home(); } }, '← Back to keys')),
      h('div', { className: 'card' }, h('h2', {}, 'Google sync'),
        g.refreshToken
          ? [h('p', {}, 'Signed in as ' + (g.email || 'your Google account')), h('div', { className: 'row' }, h('button', { onclick: () => doSync(false) }, 'Sync now'),
              h('button', { onclick: async () => { data.google = { clientId: g.clientId, clientSecret: g.clientSecret }; await save(false); settings(); } }, 'Sign out'))]
          : [h('p', { className: 'muted' }, 'One-time setup: see “Google sync setup” in the README.'), field('OAuth client ID', clientId), field('OAuth client secret', secret), signIn, codeBox]),
      h('div', { className: 'card' }, h('h2', {}, 'Updates'), h('p', { className: 'muted' }, 'Installed version ' + APP_VERSION),
        h('button', { onclick: () => checkUpdate(updateOut) }, 'Check for updates'), updateOut),
      h('div', { className: 'card' }, h('h2', {}, 'Backup'), backup,
        h('div', { className: 'row' },
          h('button', { onclick: async () => { backup.value = JSON.stringify(await Vault.seal(session, { entries: data.entries })); await P.copy(backup.value); say('Encrypted backup copied.'); } }, 'Copy encrypted backup'),
          h('button', { onclick: async () => {
            try {
              const blob = JSON.parse(backup.value);
              const o = await Vault.open(password, blob);
              data.entries = Vault.merge(data.entries, o.value.entries);
              await save(); say('Backup imported.');
            } catch (e) { say('Import failed: ' + e.message); }
          } }, 'Import'))));
  }

  async function updateInfo() {
    const portable = P.kind === 'windows' && (await desktop.isPortable());
    return { portable, info: await Updater.check(P.http, APP_VERSION, portable ? 'portable' : P.kind) };
  }

  async function checkUpdate(out) {
    out.replaceChildren(h('p', {}, 'Checking…'));
    try {
      const { portable, info } = await updateInfo();
      if (!info.available) return out.replaceChildren(h('p', {}, info.message));
      const auto = P.kind === 'windows' && !portable;
      out.replaceChildren(...[h('p', {}, info.message), info.notes ? h('p', { className: 'muted' }, info.notes.slice(0, 600)) : null,
        h('button', { className: 'primary', onclick: async () => {
          if (!auto) return P.openUrl(info.url);
          say('Downloading update…');
          try { await desktop.installUpdate(); } catch (e) { say('Update failed: ' + e.message); P.openUrl(info.url); }
        } }, auto ? 'Update and restart' : 'Download update'),
        P.kind === 'extension' ? h('p', { className: 'muted' }, 'Unzip over your extension folder, then press Reload on chrome://extensions.') : null].filter(Boolean));
    } catch (e) { out.replaceChildren(h('p', {}, 'Could not check: ' + e.message)); }
  }

  $('#addBtn').onclick = () => edit();
  $('#testAllBtn').onclick = testAll;
  $('#syncBtn').onclick = () => doSync(false);
  $('#settingsBtn').onclick = settings;
  $('#lockBtn').onclick = lock;

  lockScreen();
  updateInfo().then(({ info }) => {
    if (!info.available) return;
    const b = $('#banner');
    b.textContent = info.message + ' Open Settings → Updates.';
    b.hidden = false;
  }).catch(() => {});
})();
