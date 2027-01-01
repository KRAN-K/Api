(() => {
  const { Platform: P, Vault, Providers, Sync, Updater, Google, Tools, Connections } = globalThis;
  const $ = (s) => document.querySelector(s);
  const view = $('#view');
  const VKEY = 'vault';
  const auto = { minutes: 10, action: 'lock', onClose: false }; // chosen under Settings
  let lastActive = 0;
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
  // "Show" checkbox that reveals what is being typed in one or more secret fields.
  const revealer = (...inputs) => h('label', { className: 'check' },
    h('input', { type: 'checkbox', onchange: (ev) => inputs.forEach((i) => { i.type = ev.target.checked ? 'text' : 'password'; }) }), 'Show what I type');
  const say = (t) => { $('#status').textContent = t || ''; };
  const show = (...nodes) => view.replaceChildren(...nodes.filter(Boolean));
  const live = () => data.entries.filter((e) => !e.deleted && e.type !== 'connection');
  const saved = () => data.entries.filter((e) => !e.deleted && e.type === 'connection');
  const mask = (k) => (k.length > 10 ? k.slice(0, 4) + '••••••••' + k.slice(-4) : '••••••••');
  const THEMES = { crimson: 'Crimson (dark red and black)', terminal: 'Terminal (green)', dracula: 'Dracula (purple)', ocean: 'Ocean (blue)', light: 'Light' };
  const setTheme = (t) => { document.documentElement.dataset.theme = THEMES[t] ? t : 'crimson'; };
  P.store.get('theme').then(setTheme);

  // Activity log: kept inside the encrypted vault on this device. Never record key values.
  function log(msg) { if (data) data.log = [{ at: Date.now(), msg }, ...(data.log || [])].slice(0, 200); }

  async function copyText(text, what) {
    await P.copy(text);
    say(what + ' copied. Cleared after 30 seconds if the app is still in front.');
    setTimeout(() => P.copy(' ').catch(() => {}), 30000);
    log('copied ' + what); save(false);
  }

  let saving = Promise.resolve();
  function save(andSync = true) {
    if (!session) return saving;
    const s = session, snapshot = JSON.parse(JSON.stringify(data));
    saving = saving.catch(() => {}).then(async () => P.store.set(VKEY, await Vault.seal(s, snapshot)));
    if (andSync && data.google?.via) { clearTimeout(syncTimer); syncTimer = setTimeout(() => doSync(true), 3000); }
    return saving;
  }

  // join = { account, blob } after signing in with Google on a new device; account alone on a first device.
  async function lockScreen(autoPrompt, google) {
    const local = await P.store.get(VKEY);
    const blob = local || google?.blob;
    const exists = !!blob;
    let type = (await P.store.get('secretType')) || 'password';
    const bio = P.bio.status();
    $('#nav').hidden = true;
    const p1 = h('input', { type: 'password', autocomplete: 'off', required: true });
    const googleButton = h('button', { type: 'button', className: 'google', onclick: async () => {
      googleButton.disabled = true;
      try {
        say('Waiting for Google…');
        const r = await Google.signIn();
        say('Looking for your vault…');
        const found = await Sync.peek(P.http, r.token);
        const secret = found && (await Sync.getUnlock(P.http, r.token));
        if (secret) {
          const o = await Vault.open(secret, found);
          session = o.session; data = { ...o.value, google: r.account }; password = secret;
          log('logged in with Google');
          signedIn('your Google account');
          await save(false);
          $('#nav').hidden = false; say(''); bump(); home(); doSync(true);
          return;
        }
        say(found ? 'Vault found. Enter the password or PIN you chose for it.' : `Signed in as ${r.account.email || 'your Google account'}. Now choose a password or PIN.`);
        lockScreen(false, { account: r.account, token: r.token, blob: found });
      } catch (e) { say(e.message); googleButton.disabled = false; }
    } }, 'Sign in with Google');
    const p2 = h('input', { type: 'password', autocomplete: 'off', required: !exists });
    const name = () => (type === 'pin' ? 'PIN' : 'password');
    const l1 = h('span', {}), l2 = h('span', {}), hint = h('p', { className: 'muted' });
    const useBio = h('input', { type: 'checkbox' });
    const useGoogle = h('input', { type: 'checkbox' });
    const setType = (t) => {
      type = t;
      for (const i of [p1, p2]) i.inputMode = t === 'pin' ? 'numeric' : 'text';
      l1.textContent = t === 'pin' ? 'PIN' : 'Master password';
      l2.textContent = 'Repeat it';
      hint.textContent = (t === 'pin'
        ? 'At least 6 digits. A PIN is much easier to guess than a long password if someone gets a copy of your encrypted vault. '
        : 'At least 8 characters. ') + 'It cannot be recovered. Use the same one on every synced device.';
    };
    setType(type);
    const choice = (value, text) => h('label', { className: 'check' }, h('input', { type: 'radio', name: 'type', checked: type === value, onchange: () => { p1.value = p2.value = ''; setType(value); } }), text);

    async function finish(secret) {
      password = secret;
      say('');
      $('#nav').hidden = false;
      bump(); home();
      if (google && useGoogle.checked) {
        try {
          await Sync.setUnlock(P.http, google.token, secret);
          log('Log in with Google turned on'); await save(false);
          say('Log in with Google is on.');
        } catch (e) { say('Log in with Google was not turned on: ' + e.message); }
      }
      if (useBio.checked) {
        try { await P.bio.enable(secret); say('Fingerprint / face unlock is on.'); }
        catch (e) { say('Fingerprint / face unlock was not turned on: ' + e.message); }
      }
      if (data?.google) doSync(true);
    }
    async function unlock(secret, how = 'your ' + name()) {
      const at = epoch;
      const o = await Vault.open(secret, blob);
      if (at !== epoch || session) return;
      session = o.session; data = o.value;
      log('unlocked');
      signedIn(how);
      if (await P.store.get('dropGoogle')) { // the app was closed with "log out on close" on
        if (data.google) await Google.signOut(data.google);
        delete data.google;
        await P.store.remove('dropGoogle');
        await save(false);
      }
      if (data.google?.refreshToken && !data.google.via) data.google.via = 'device';
      if (data.google && !data.google.via) delete data.google;
      if (google) { // signed in with Google just before unlocking
        data.google = google.account;
        await save(false);
      }
      if (!local) {
        await P.store.set('secretType', /^\d+$/.test(secret) ? 'pin' : 'password');
      }
      await P.store.remove('fails');
      await finish(secret);
    }
    const loginButton = h('button', { type: 'button', className: 'google', onclick: async () => {
      loginButton.disabled = true;
      try {
        say('Waiting for Google…');
        const r = await Google.signIn();
        const secret = await Sync.getUnlock(P.http, r.token);
        if (!secret) {
          say(`Signed in as ${r.account.email || 'your Google account'}. Enter your password or PIN this one time, and tick the Google box to skip it from now on.`);
          return lockScreen(false, { account: r.account, token: r.token });
        }
        await unlock(secret, 'your Google account');
      } catch (e) { say(e.message === 'Wrong master password' ? 'That Google account’s saved password does not open this vault.' : e.message); loginButton.disabled = false; }
    } }, 'Log in with Google');
    async function withBio() {
      try { await unlock(await P.bio.unlock(), 'fingerprint / face'); }
      catch (e) { say(e.message === 'cancelled' ? '' : e.message); }
    }

    const form = h('form', { className: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      const button = form.querySelector('button.primary');
      button.disabled = true;
      try {
        if (exists) {
          const fails = (await P.store.get('fails')) || { n: 0, until: 0 };
          const wait = Math.ceil((fails.until - Date.now()) / 1000);
          if (wait > 0) throw new Error(`Too many wrong tries. Wait ${wait} seconds.`);
          say('Working…');
          try { await unlock(p1.value); }
          catch (e) {
            if (e.message !== 'Wrong master password') throw e;
            fails.n++;
            if (fails.n >= 5) fails.until = Date.now() + 30000 * (fails.n - 4);
            await P.store.set('fails', fails);
            throw new Error('Wrong ' + name());
          }
        } else {
          if (type === 'pin' && !/^\d{6,}$/.test(p1.value)) throw new Error('A PIN needs at least 6 digits');
          if (type === 'password' && p1.value.length < 8) throw new Error('Use at least 8 characters');
          if (p1.value !== p2.value) throw new Error('The two entries do not match');
          say('Working…');
          session = await Vault.createSession(p1.value); data = { entries: [], google: google?.account };
          await save(false);
          await P.store.set('secretType', type);
          signedIn('your new ' + name());
          await finish(p1.value);
        }
      } catch (e) { say(e.message); }
      button.disabled = false;
    } },
      h('h2', {}, exists ? 'Unlock your vault' : 'Protect your vault'),
      local && !google ? loginButton : null,
      !local && !google ? [googleButton, h('p', { className: 'muted' }, 'Or continue below without Google.')] : null,
      exists ? null : h('div', { className: 'row' }, choice('password', 'Password'), choice('pin', 'PIN code')),
      exists ? null : hint,
      h('label', {}, l1, p1),
      exists ? null : h('label', {}, l2, p2),
      revealer(p1, p2),
      google ? h('label', { className: 'check' }, useGoogle, 'Log in with Google from now on (saves this in your Google Drive, so your Google account alone can open your keys)') : null,
      bio === 'ready' && !auto.onClose && !(local && P.bio.enabled()) ? h('label', { className: 'check' }, useBio, 'Unlock with fingerprint or face next time') : null,
      h('div', { className: 'row' },
        h('button', { className: 'primary' }, exists ? 'Unlock' : 'Create vault'),
        local && P.bio.enabled() ? h('button', { type: 'button', onclick: withBio }, 'Use fingerprint / face') : null));
    show(form);
    if (local && P.bio.enabled() && autoPrompt) withBio();
    else p1.focus();
  }

  function lock() {
    epoch++; cancelLogin = true;
    clearTimeout(syncTimer); clearTimeout(idleTimer);
    session = password = data = null;
    say(''); lockScreen();
  }
  // Lock only closes the vault. Log out also drops the Google sign-in and quick unlock on this device.
  async function logout(timed) {
    if (timed !== true && !confirm('Log out? Google sign-in and fingerprint / face unlock are turned off on this device. Your saved keys stay here, locked with your password or PIN.')) return;
    const account = data.google;
    delete data.google;
    try {
      if (account) await Google.signOut(account);
      P.bio.disable();
      log('logged out');
      await save(false);
    } catch (e) { data.google = account; return say('Log out failed: ' + e.message); }
    lock();
    say(timed === true ? 'Logged out after being idle.' : 'Logged out.');
  }
  const idle = () => (auto.action === 'logout' ? logout(true) : lock());
  function bump() {
    clearTimeout(idleTimer);
    if (!session || !auto.minutes) return;
    lastActive = Date.now();
    idleTimer = setTimeout(idle, auto.minutes * 60000);
  }
  // Phones pause timers in the background, so check the clock when you come back.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session && auto.minutes && Date.now() - lastActive >= auto.minutes * 60000) idle();
  });
  ['click', 'keydown', 'touchstart'].forEach((e) => document.addEventListener(e, bump, { passive: true }));

  const opened = new Set(); // cards you have unfolded stay unfolded while the list redraws
  const table = (rows) => h('table', {}, rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v))));

  // A note typed on the card saves itself when the box loses focus, so a Test can't discard it.
  function noteBox(e) {
    const status = h('span', { className: 'muted' });
    const box = h('textarea', { className: 'note', rows: 3, value: e.notes || '', placeholder: 'Type a note for this key…', 'aria-label': 'Notes' });
    const store = async () => {
      const cur = data.entries.find((x) => x.id === e.id && !x.deleted), text = box.value.trim();
      if (!cur || (cur.notes || '') === text) return;
      cur.notes = e.notes = text; cur.updatedAt = e.updatedAt = Date.now();
      log('noted ' + (cur.label || cur.provider));
      await save(); status.textContent = 'Saved';
    };
    box.addEventListener('change', store);
    box.addEventListener('input', () => { status.textContent = ''; });
    return [h('h4', {}, 'Notes'), box, h('div', { className: 'row' }, h('button', { onclick: store }, 'Save note'), status)];
  }

  async function loadFree(entry) {
    const cur = () => data.entries.find((x) => x.id === entry.id && !x.deleted);
    const at = epoch;
    let free;
    try { free = await Providers.freeModels(entry, P.http); }
    catch (err) { return 'Could not load the free models: ' + err.message; }
    const now = cur();
    if (at !== epoch || !free || !now || now.key !== entry.key) return '';
    now.free = entry.free = free;
    await save();
    return '';
  }

  // A drop-down of the free models only. Choosing one copies its name.
  function freeBox(e) {
    const c = Providers.catalogs[e.provider];
    const box = h('div', {});
    const draw = (problem) => {
      const f = e.free;
      const pick = h('select', { 'aria-label': 'Free models', onchange: async () => {
        if (!pick.value) return;
        await P.copy(pick.value); say(pick.value + ' copied.');
      } }, h('option', { value: '' }, `${f?.ids.length || 0} free model(s): choose one to copy`), (f?.ids || []).map((id) => h('option', { value: id }, id)));
      const button = h('button', { onclick: async () => { button.disabled = true; button.textContent = 'Loading…'; draw(await loadFree(e)); } }, f ? 'Refresh' : 'Load free models');
      box.replaceChildren(...[h('h4', {}, 'Free models'),
        f?.ids.length ? pick : null,
        f && !f.ids.length ? h('p', { className: 'muted' }, f.known ? 'No free chat models right now.' : 'This provider does not say which models are free.') : null,
        f?.ids.length ? h('p', { className: 'muted' }, `Base URL: ${c.base} · free models can still have daily limits.`) : null,
        problem ? h('p', { className: 'muted' }, problem) : null,
        h('div', { className: 'row' }, button)].filter(Boolean));
    };
    if (c) draw(); else box.replaceChildren(h('h4', {}, 'Free models'), h('p', { className: 'muted' }, 'No free model list for this provider.'));
    return box;
  }

  async function copyFree() {
    say('Loading free models…');
    const at = epoch;
    let failed = 0;
    for (const e of live().filter((x) => Providers.catalogs[Providers.providerFor(x)])) {
      e.provider = Providers.providerFor(e);
      if (await loadFree(e)) failed++;
      if (at !== epoch) return;
    }
    const providers = Providers.freeReport(live());
    if (!providers.length) return say('No free models found for your saved keys.');
    await P.copy(JSON.stringify({ about: 'Free models for my saved API providers. OpenAI-compatible base URLs. Keys are not included.', providers }, null, 2));
    say(`Copied the free models from ${providers.length} provider(s). No keys included.` + (failed ? ` ${failed} list(s) could not be loaded.` : ''));
    if (!view.querySelector('form')) home();
  }

  function card(e) {
    const c = e.lastCheck;
    const p = Providers.list[e.provider] || Providers.list.custom;
    const keyEl = h('div', { className: 'key' }, mask(e.key));
    const reveal = h('button', { onclick: () => { const hidden = reveal.textContent === 'Show'; keyEl.textContent = hidden ? e.key : mask(e.key); reveal.textContent = hidden ? 'Hide' : 'Show'; } }, 'Show');
    const state = c?.status || 'untested';
    const page = Tools.renewUrl(e);
    const due = expiry(e);
    // Delete sits at the bottom of the card and asks a second time.
    const danger = h('div', { className: 'danger-zone' });
    const askDelete = () => danger.replaceChildren(h('button', { className: 'link danger', onclick: () => danger.replaceChildren(
      h('p', {}, `Delete "${e.label || p.name}" on all synced devices? This cannot be undone.`),
      h('div', { className: 'spread' },
        h('button', { onclick: askDelete }, 'Cancel'),
        h('button', { className: 'danger', onclick: () => {
          data.entries = data.entries.map((x) => (x.id === e.id ? Vault.tombstone(x) : x)); log('deleted ' + (e.label || p.name)); save(); home();
        } }, 'Yes, delete'))) }, 'Delete this key…'));
    askDelete();
    // Test from the closed card: the click must not also open or close it.
    const quick = h('button', { className: 'quick', 'aria-label': 'Test ' + (e.label || p.name), onclick: async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      quick.disabled = true; quick.textContent = 'Testing…';
      try { await test(e); } finally { quick.disabled = false; quick.textContent = 'Test'; }
    } }, 'Test');
    return h('details', { className: 'card fold', open: opened.has(e.id), ontoggle: (ev) => { opened[ev.target.open ? 'add' : 'delete'](e.id); } },
      h('summary', {}, h('span', { className: 'arrow', 'aria-hidden': 'true' }), h('h3', {}, e.label || p.name), due ? h('span', { className: 'due' }, due === 'past' ? 'expired' : 'expires soon') : null, quick, h('span', { className: 'dot ' + state, title: state, 'aria-label': state })),
      h('div', { className: 'spread' }, h('div', { className: 'muted' }, p.name), h('span', { className: 'pill ' + state }, state)),
      expiry(e) ? h('div', { className: 'muted' }, expiry(e) === 'past' ? 'This key has EXPIRED.' : 'This key expires SOON.') : null,
      keyEl,
      h('div', { className: 'row' },
        h('button', { onclick: () => copyText(e.key, 'Key') }, 'Copy'),
        h('button', { onclick: () => copyText(Tools.toEnv([e]), '.env line') }, '.env'),
        h('button', { onclick: async () => { try { await copyText(await Tools.curl(e), 'curl command'); } catch (err) { say(err.message); } } }, 'curl'),
        reveal,
        h('button', { onclick: () => test(e, false) }, 'Test'),
        h('button', { title: 'Sends one tiny request to read rate limits. May cost a fraction of a cent.', onclick: () => test(e, true) }, 'Deep check'),
        h('button', { onclick: () => edit(e) }, 'Edit')),
      h('h4', {}, 'Details'),
      table(Tools.about(e)),
      h('h4', {}, 'Account and limits'),
      h('p', { className: 'muted' }, c ? `${c.message} · checked ${new Date(c.at).toLocaleString()}` : 'Press Test to read account details and limits.'),
      c?.rows?.length ? table(c.rows) : null,
      h('p', { className: 'muted' }, p.note),
      freeBox(e),
      noteBox(e),
      h('h4', {}, 'Expiry'),
      h('p', { className: 'muted' }, e.expires ? `Expires ${e.expires}. ` : 'No expiry date saved. ', 'A key cannot extend itself: renew it on the provider’s site, then paste the new one in with Edit.'),
      page ? h('button', { onclick: () => P.openUrl(page) }, 'Renew on provider’s site') : null,
      danger);
  }

  function expiry(e) {
    if (!e.expires) return '';
    const days = (Date.parse(e.expires) - Date.now()) / 86400000;
    return days < -1 ? 'past' : days < 14 ? 'soon' : '';
  }

  const FILTERS = {
    all: () => true,
    active: (e) => e.lastCheck?.status === 'active',
    problem: (e) => ['invalid', 'nocredit', 'limited', 'ratelimited'].includes(e.lastCheck?.status),
    expiring: (e) => !!expiry(e),
    untested: (e) => !e.lastCheck
  };
  let filterName = 'all';

  let query = '';
  let opened_ = null; // how and when this session was unlocked
  const signedIn = (how) => { opened_ = { how, at: new Date() }; };
  // Top of the home page: who is signed in, through what, and why the vault is open.
  function whoCard() {
    const g = data.google;
    const system = { android: 'Android app', extension: 'Chrome extension', windows: 'Windows app', web: 'web page' }[P.kind] || P.kind;
    const through = { android: 'Google Play services on this Android device', extension: 'Chrome’s Google sign-in', desktop: 'your web browser', device: 'a Google device code' }[g?.via];
    const stays = auto.minutes ? `It ${auto.action === 'logout' ? 'logs out' : 'locks'} after ${auto.minutes} minute${auto.minutes === 1 ? '' : 's'} without use` : 'It stays open until you press Lock or Log out';
    return h('div', { className: 'card who' },
      h('p', {}, h('b', {}, g ? 'Logged in as ' + (g.email || 'your Google account') : 'Not logged in to Google')),
      h('p', { className: 'muted' }, g ? `Google account, through ${through || 'Google'}. Used to sync your keys with your Google Drive.` : 'Your keys are only on this device. Sign in under Sync to share them.'),
      h('p', { className: 'muted' }, `${system} · opened ${opened_ ? `with ${opened_.how} at ${opened_.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'earlier'}. ${stays}${auto.onClose ? ', and logs out when closed' : ''}.`));
  }
  // Keys saved as "Other" move to their built-in provider as soon as the list is shown. Nothing is sent.
  function adopt() {
    let moved = 0;
    for (const e of live()) {
      const provider = Providers.providerFor(e);
      if (provider === e.provider) continue;
      e.provider = provider; e.updatedAt = Date.now(); moved++;
    }
    if (moved) save();
  }

  function home() {
    adopt();
    const search = h('input', { type: 'search', placeholder: 'grep name, provider or note…', value: query });
    const list = h('div', {});
    const stats = h('div', { className: 'stats' });
    const draw = () => {
      query = search.value;
      const q = query.toLowerCase();
      const items = live().filter(FILTERS[filterName]).filter((e) => [e.label, Providers.list[e.provider]?.name, e.notes].join(' ').toLowerCase().includes(q));
      list.replaceChildren(...(items.length ? items.map(card) : [h('p', { className: 'muted' }, live().length ? '// no matches' : '// no keys yet. Choose “Add key”, or import a file under Settings.')]));
      stats.replaceChildren(...Object.entries(FILTERS).map(([name, match]) => h('button', { className: 'stat' + (name === filterName ? ' on' : ''), onclick: () => { filterName = name; draw(); } },
        h('b', {}, String(live().filter(match).length)), h('span', {}, name))));
    };
    search.addEventListener('input', draw);
    draw();
    show(whoCard(), stats, h('div', { className: 'card' }, search, h('button', { className: 'primary wide', onclick: testAll }, 'Test all keys'), h('button', { className: 'wide', onclick: copyFree }, 'Copy free models for my chat AI')), list);
  }

  function importText() {
    const text = h('textarea', { rows: 8, spellcheck: false, placeholder: 'Paste text or a .env file here…' });
    const file = h('input', { type: 'file', accept: '.txt,.env,.md,.csv,.log,text/*', onchange: async () => {
      const f = file.files[0];
      if (!f) return;
      if (f.size > 1000000) return say('That file is too big (1 MB limit).');
      text.value = await f.text();
      preview();
    } });
    const found = h('div', {});
    let picks = [];
    const importButton = h('button', { className: 'primary', disabled: true }, 'Import');
    function preview() {
      const have = new Set(live().map((e) => e.key));
      const items = Tools.fromText(text.value);
      picks = items.filter((e) => !have.has(e.key)).map((e) => ({ e, box: h('input', { type: 'checkbox', checked: true }) }));
      const skipped = items.length - picks.length;
      found.replaceChildren(h('p', { className: 'muted' }, `${picks.length} new key(s) found` + (skipped ? `, ${skipped} already saved` : '')),
        ...picks.map(({ e, box }) => h('label', { className: 'check' }, box, `${e.label || '(no name)'} · ${Providers.list[e.provider].name} · ${mask(e.key)}` + (e.expires ? ' · expires ' + e.expires : ''))));
      importButton.disabled = !picks.length;
    }
    text.addEventListener('input', preview);
    show(h('form', { className: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      const now = Date.now();
      const added = picks.filter((p) => p.box.checked).map(({ e }, i) => ({ ...e, id: crypto.randomUUID(), createdAt: now + i, updatedAt: now }));
      if (!added.length) return say('Nothing is ticked.');
      data.entries = Vault.merge(data.entries, added);
      log(`imported ${added.length} keys from text`);
      await save(); home(); say(`Imported ${added.length} key(s).`);
    } },
      h('h2', {}, 'Import from text'),
      h('p', { className: 'muted' }, 'Choose a .txt or .env file, or paste. Names, expiry dates (YYYY-MM-DD) and “note:” lines are picked up. Delete the file afterwards: it is not encrypted.'),
      field('File', file), text, found,
      h('div', { className: 'row tools' }, importButton, h('button', { type: 'button', onclick: settings }, 'Cancel'))));
  }

  function showLog() {
    const lines = (data.log || []).map((l) => `[${new Date(l.at).toLocaleString()}] ${l.msg}`);
    show(h('div', { className: 'card' }, h('button', { onclick: home }, '← Back to keys')),
      h('div', { className: 'card' }, h('h2', {}, 'Activity log'), h('pre', { className: 'log' }, lines.join('\n') || '// nothing yet'),
        h('p', { className: 'muted' }, 'Kept encrypted on this device only.')));
  }

  async function test(entry, deep) {
    const at = epoch;
    const provider = Providers.providerFor(entry);
    if (provider !== entry.provider) { entry.provider = provider; entry.updatedAt = Date.now(); }
    if (entry.provider === 'custom' && entry.testUrl && !(await P.allowHost(entry.testUrl).catch(() => false))) return say('Permission for that address was declined.');
    say(`Testing ${entry.label || entry.provider}…`);
    const result = await Providers.check(entry, P.http, deep);
    if (at !== epoch) return;
    const cur = data.entries.find((x) => x.id === entry.id);
    if (!cur || cur.deleted || cur.key !== entry.key) return;
    cur.lastCheck = result;
    if (result.status === 'active' && Providers.catalogs[cur.provider]) await loadFree(cur);
    if (at !== epoch) return;
    const expires = Tools.expiryFrom(result); // fill in the date when the service reports one
    if (expires && expires !== cur.expires) { cur.expires = expires; cur.updatedAt = Date.now(); }
    log(`test ${cur.label || cur.provider}: ${result.status}`);
    await save(); say(`${cur.label || cur.provider}: ${result.message}`);
    if (!view.querySelector('form')) home();
  }

  let testingAll = false;
  async function testAll() {
    if (testingAll) return;
    const items = live();
    if (!items.length) return say('No keys to test yet.');
    testingAll = true;
    const at = epoch;
    try {
      for (const e of items) { if (at !== epoch) return; await test(e, false); }
      if (at !== epoch) return;
      const active = live().filter(FILTERS.active).length, problem = live().filter(FILTERS.problem).length;
      say(`Tested ${items.length} key(s): ${active} active, ${problem} with a problem.`);
    } finally { testingAll = false; }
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
    let picked = !!entry;
    provider.addEventListener('change', () => { picked = true; toggle(); });
    key.addEventListener('input', () => { const found = Tools.detect(key.value); if (!picked && found) { provider.value = found; toggle(); } });
    toggle();
    show(h('form', { className: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      const now = Date.now();
      const next = { id: e.id || crypto.randomUUID(), createdAt: e.createdAt || now, updatedAt: now, provider: provider.value, label: label.value.trim(), key: key.value.trim(), expires: expires.value, notes: notes.value.trim(), testUrl: testUrl.value.trim(), header: header.value.trim(), prefix: prefix.value,
        lastCheck: e.key === key.value.trim() && e.provider === provider.value ? e.lastCheck : undefined };
      data.entries = Vault.merge([...data.entries.filter((x) => x.id !== next.id), next], []);
      log((entry ? 'edited ' : 'added ') + (next.label || next.provider));
      await save(); home();
    } },
      h('h2', {}, entry ? 'Edit key' : 'Add key'),
      field('Provider', provider), field('Name', label), field('API key', key), revealer(key), custom, field('Expiry date (optional)', expires), field('Notes, plan or limits (optional)', notes),
      h('div', { className: 'row' }, h('button', { className: 'primary' }, 'Save'), h('button', { type: 'button', onclick: () => home() }, 'Cancel'))));
  }

  // Connections are saved with the keys (encrypted and synced) but are not listed as keys.
  let reading = false;
  async function readFrom(name, run) {
    if (reading) return say('Still reading. Wait for it to finish.');
    reading = true;
    const at = epoch;
    try {
      say(`Connecting to ${name}…`);
      const out = await run((t) => { if (at === epoch) say(t); });
      if (at !== epoch) return;
      say('');
      showFound(name, out);
    } catch (e) { if (at === epoch) say(e.message); }
    finally { reading = false; }
  }

  function showFound(name, out) {
    const have = new Set(live().map((e) => e.key));
    const picks = out.found.filter((e) => !have.has(e.key)).map((e) => ({ e, box: h('input', { type: 'checkbox', checked: true }) }));
    const skipped = out.found.length - picks.length;
    log(`read ${name}: ${out.found.length} keys`);
    show(h('form', { className: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      const now = Date.now();
      const added = picks.filter((p) => p.box.checked).map(({ e }, i) => ({ ...e, id: crypto.randomUUID(), createdAt: now + i, updatedAt: now }));
      if (!added.length) return say('Nothing is ticked.');
      data.entries = Vault.merge(data.entries, added);
      log(`imported ${added.length} keys from ${name}`);
      await save(); home(); say(`Imported ${added.length} key(s).`);
    } },
      h('h2', {}, 'Found in ' + name),
      h('p', { className: 'muted' }, `${picks.length} new key(s)` + (skipped ? `, ${skipped} already saved` : '')),
      picks.map(({ e, box }) => h('label', { className: 'check' }, box, h('span', {}, `${e.label} · ${mask(e.key)}`, h('div', { className: 'muted' }, e.notes || '')))),
      out.seen.length ? h('details', {}, h('summary', { className: 'muted' }, `${out.seen.length} name(s) with no readable value`), h('pre', { className: 'log' }, out.seen.join('\n'))) : null,
      out.problems.map((t) => h('p', { className: 'muted' }, t)),
      h('div', { className: 'row tools' }, h('button', { className: 'primary', disabled: !picks.length }, 'Import'), h('button', { type: 'button', onclick: connectionsScreen }, 'Back'))));
  }

  const runConnection = (c) => readFrom(c.label, async (progress) => {
    if (c.kind === 'github') return Connections.github(c.key, P.http, progress);
    if (!(await P.allowHost(c.url))) throw new Error('Permission for that address was declined.');
    return Connections.custom(c, P.http);
  });

  async function addConnection(c) {
    const now = Date.now();
    data.entries = Vault.merge(data.entries, [{ ...c, type: 'connection', provider: 'custom', id: crypto.randomUUID(), createdAt: now, updatedAt: now }]);
    log('added connection ' + c.label);
    await save(); connectionsScreen(); say(c.label + ' saved.');
  }

  function connectionsScreen() {
    const ghToken = h('input', { type: 'password', autocomplete: 'off', spellcheck: false, required: true });
    const name = h('input', { required: true, maxLength: 40, placeholder: 'My service' });
    const url = h('input', { type: 'url', required: true, placeholder: 'https://api.example.com/v1/keys' });
    const header = h('input', { value: 'Authorization' });
    const prefix = h('input', { value: 'Bearer ' });
    const token = h('input', { type: 'password', autocomplete: 'off', spellcheck: false, required: true });
    const list = saved();
    show(
      h('div', { className: 'card' }, h('button', { onclick: home }, '← Back to keys')),
      list.length ? h('div', { className: 'card' }, h('h2', {}, 'Your connections'), list.map((c) => h('div', { className: 'spread' }, h('b', {}, c.label),
        h('div', { className: 'row' },
          h('button', { onclick: () => runConnection(c) }, 'Get keys'),
          h('button', { className: 'danger', onclick: async () => {
            if (!confirm(`Remove "${c.label}" on all synced devices?`)) return;
            data.entries = data.entries.map((x) => (x.id === c.id ? Vault.tombstone(x) : x)); await save(); connectionsScreen();
          } }, 'Remove'))))) : null,
      h('div', { className: 'card' }, h('h2', {}, 'Google Cloud API keys'),
        h('p', { className: 'muted' }, 'Lists the API keys in all your Google Cloud projects, with their restrictions. Read-only. In the project you made for this app, first enable “API Keys API” and “Cloud Resource Manager API”.'),
        h('div', { className: 'row' },
          h('button', { className: 'google', onclick: () => readFrom('Google Cloud', async (progress) => Connections.googleCloud(await Google.cloudToken(), P.http, progress)) }, 'Show my Google keys'),
          h('button', { onclick: () => P.openUrl('https://console.cloud.google.com/apis/library/apikeys.googleapis.com') }, 'Enable API Keys API'),
          h('button', { onclick: () => P.openUrl('https://console.cloud.google.com/apis/library/cloudresourcemanager.googleapis.com') }, 'Enable Resource Manager'))),
      h('form', { className: 'card', onsubmit: async (ev) => { ev.preventDefault(); await addConnection({ kind: 'github', label: 'GitHub', key: ghToken.value.trim() }); } },
        h('h2', {}, 'Connect GitHub'),
        h('p', { className: 'muted' }, 'Make a fine-grained token with read-only access to Contents, Secrets and Secret scanning alerts. GitHub shows Actions secret names only, never their values.'),
        h('button', { type: 'button', onclick: () => P.openUrl('https://github.com/settings/personal-access-tokens/new') }, 'Make a token on GitHub'),
        field('GitHub token', ghToken), revealer(ghToken), h('button', { className: 'primary' }, 'Save')),
      h('form', { className: 'card', onsubmit: async (ev) => {
        ev.preventDefault();
        if (!/^https:\/\//i.test(url.value)) return say('The address must start with https://');
        await addConnection({ kind: 'custom', label: name.value.trim(), url: url.value.trim(), header: header.value.trim(), prefix: prefix.value, key: token.value.trim() });
      } },
        h('h2', {}, 'Add another service'),
        h('p', { className: 'muted' }, 'For any service with a web address that lists your keys as JSON. Check its API documentation for the address. Your token is sent only there.'),
        field('Name', name), field('“List keys” address', url), field('Header name', header), field('Text before the token', prefix), field('Token', token), revealer(token), h('button', { className: 'primary' }, 'Save')));
  }

  let syncing = false;
  async function doSync(quiet) {
    if (!data?.google?.via) { if (!quiet && data) { settings(); say('Sign in with Google first.'); } return; }
    if (syncing) { clearTimeout(syncTimer); syncTimer = setTimeout(() => doSync(true), 5000); return; }
    syncing = true;
    const at = epoch;
    try {
      say('Syncing…');
      const token = await Google.token(data.google);
      if (at !== epoch) return;
      const merged = await Sync.sync({ http: P.http, token, password, session, entries: data.entries });
      if (at !== epoch) return;
      const before = JSON.stringify(data.entries);
      data.entries = Vault.merge(data.entries, merged); // keep edits made while syncing
      log('synced');
      await save(false);
      say('Synced ' + new Date().toLocaleTimeString());
      if (before !== JSON.stringify(data.entries) && !view.querySelector('form, textarea:not(.note)') && !document.activeElement?.matches?.('textarea')) home();
    } catch (e) { if (at === epoch) { say('Sync failed: ' + e.message); log('sync failed: ' + e.message); } }
    finally { syncing = false; }
  }

  function settings() {
    const g = data.google;
    const clientId = h('input', { autocomplete: 'off' });
    const secret = h('input', { type: 'password', autocomplete: 'off' });
    const codeBox = h('div', {});
    const connect = async (account) => { data.google = account; log('signed in to Google'); await save(false); settings(); doSync(false); };
    const oneTap = h('button', { className: 'google', onclick: async () => {
      const at = epoch;
      oneTap.disabled = true;
      try {
        say('Waiting for Google…');
        const r = await Google.signIn();
        if (at === epoch) await connect(r.account);
      } catch (e) { if (at === epoch) { say(e.message); oneTap.disabled = false; } }
    } }, 'Sign in with Google');
    // Fallback for devices without Google Play or before one-tap is set up.
    const codeSignIn = h('button', { onclick: async () => {
      const at = epoch;
      codeSignIn.disabled = true; cancelLogin = false;
      try {
        const id = clientId.value.trim(), sec = secret.value.trim();
        if (!id || !sec) throw new Error('Enter the client ID and client secret first');
        const dc = await Sync.startLogin(P.http, id);
        codeBox.replaceChildren(h('p', {}, 'Open the Google page and enter this code:'), h('p', { className: 'code' }, dc.user_code),
          h('button', { onclick: () => P.openUrl(dc.verification_url) }, 'Open ' + dc.verification_url));
        const r = await Sync.finishLogin(P.http, id, sec, dc, undefined, () => cancelLogin || at !== epoch);
        if (at === epoch) await connect({ via: 'device', clientId: id, clientSecret: sec, refreshToken: r.refreshToken, email: r.email });
      } catch (e) { if (at === epoch) { say(e.message); codeSignIn.disabled = false; } }
    } }, 'Get a code');

    const backup = h('textarea', { rows: 4, placeholder: 'Encrypted backup text appears here, or paste one to import' });
    const updateOut = h('div', {});
    const sections = [
      h('div', { className: 'card' }, h('h2', {}, 'Import and export'),
        h('div', { className: 'row' },
          h('button', { onclick: importText }, 'Upload .txt / .env'),
          h('button', { onclick: () => (live().length ? copyText(Tools.toEnv(live()), 'All keys as .env') : say('No keys to export.')) }, 'Copy all as .env'))),
      h('div', { className: 'card' }, h('h2', {}, 'Google sync'),
        g?.via
          ? [h('p', {}, 'Signed in as ' + (g.email || 'your Google account')), h('div', { className: 'row' }, h('button', { onclick: () => doSync(false) }, 'Sync now'),
              h('button', { onclick: async () => { await Google.signOut(g); delete data.google; await save(false); settings(); } }, 'Sign out')),
              h('p', { className: 'muted' }, 'Log in with Google: open the vault with your Google account instead of typing. It saves your password or PIN in this app’s hidden Drive folder, so anyone who gets into your Google account can read your keys.'),
              h('div', { className: 'row' }, h('button', { onclick: () => googleLogin(true) }, 'Turn on'), h('button', { onclick: () => googleLogin(false) }, 'Turn off'))]
          : [oneTap, h('details', {}, h('summary', { className: 'muted' }, 'Sign in with a code instead'),
              field('OAuth client ID (TVs and Limited Input type)', clientId), field('OAuth client secret', secret), revealer(secret), codeSignIn, codeBox)]),
      logoutCard(),
      bioCard(),
      themeCard(),
      h('div', { className: 'card' }, h('h2', {}, 'Updates'), h('p', { className: 'muted' }, 'Installed version ' + APP_VERSION),
        h('button', { onclick: () => checkUpdate(updateOut) }, 'Check for updates'), P.kind === 'extension' && SelfUpdate.supported() ? folderCheck() : null, updateOut),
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
          } }, 'Import')))
    ].filter(Boolean);
    const none = h('p', { className: 'muted', hidden: true }, '// no setting matches');
    const find = h('input', { type: 'search', placeholder: 'Search settings…', oninput: () => {
      const q = find.value.trim().toLowerCase();
      sections.forEach((s) => { s.hidden = !s.textContent.toLowerCase().includes(q); });
      none.hidden = sections.some((s) => !s.hidden);
    } });
    show(h('div', { className: 'card' }, h('button', { onclick: () => { cancelLogin = true; home(); } }, '← Back to keys'), find), ...sections, none);
  }

  async function googleLogin(on) {
    if (on && !confirm('Anyone who gets into your Google account will be able to read your keys. Turn on Log in with Google?')) return;
    const at = epoch;
    try {
      say('Saving…');
      const token = await Google.token(data.google);
      if (at !== epoch) return;
      await Sync.setUnlock(P.http, token, on ? password : null);
      log('Log in with Google turned ' + (on ? 'on' : 'off'));
      await save(false);
      say('Log in with Google is ' + (on ? 'on.' : 'off.'));
    } catch (e) { say(e.message); }
  }

  function logoutCard() {
    const store = () => { P.store.set('auto', auto); bump(); };
    const pick = (options, value, set) => {
      const el = h('select', { onchange: () => { set(el.value); store(); } }, options.map(([v, text]) => h('option', { value: v }, text)));
      el.value = String(value);
      return el;
    };
    return h('div', { className: 'card' }, h('h2', {}, 'Auto log out'),
      field('When idle for', pick([['1', '1 minute'], ['5', '5 minutes'], ['10', '10 minutes'], ['30', '30 minutes'], ['60', '1 hour'], ['0', 'Never']], auto.minutes, (v) => { auto.minutes = Number(v); })),
      field('Then', pick([['lock', 'Lock (stay signed in)'], ['logout', 'Log out']], auto.action, (v) => { auto.action = v; })),
      h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: auto.onClose, onchange: (ev) => { auto.onClose = ev.target.checked; store(); settings(); } }), 'Log out when I close the app'),
      auto.onClose ? h('p', { className: 'muted' }, P.kind === 'extension' ? 'The extension window closes whenever you click away, so this logs you out each time.' : 'Fingerprint / face unlock will not stay on after you close the app.') : null);
  }

  function themeCard() {
    const select = h('select', { onchange: async () => { setTheme(select.value); await P.store.set('theme', select.value); } }, Object.entries(THEMES).map(([id, name]) => h('option', { value: id }, name)));
    select.value = document.documentElement.dataset.theme || 'crimson';
    return h('div', { className: 'card' }, h('h2', {}, 'Theme'), select);
  }

  function bioCard() {
    const status = P.bio.status();
    if (status === 'unsupported') return null;
    const on = P.bio.enabled();
    return h('div', { className: 'card' }, h('h2', {}, 'Fingerprint / face unlock'),
      status !== 'ready' && !on ? h('p', { className: 'muted' }, 'Add a fingerprint or face in your phone’s settings first.') : h('button', { onclick: async () => {
        try { if (on) P.bio.disable(); else await P.bio.enable(password); settings(); }
        catch (e) { say(e.message === 'cancelled' ? '' : e.message); }
      } }, on ? 'Turn off' : 'Turn on'));
  }

  async function updateInfo() {
    const portable = P.kind === 'windows' && (await desktop.isPortable());
    return { portable, info: await Updater.check(P.http, APP_VERSION, portable ? 'portable' : P.kind) };
  }

  async function getUpdate(found) {
    const { portable, info } = found;
    if (P.kind !== 'windows' || portable) return P.openUrl(info.url);
    say('Downloading update…');
    try { await desktop.installUpdate(); } catch (e) { say('Update failed: ' + e.message); P.openUrl(info.url); }
  }

  // The version button and banner show what the last check found.
  let update = null, checkedAt = 0;
  function showUpdate(found) {
    update = found.info.available ? found : null;
    const version = $('#verBtn'), banner = $('#banner');
    version.textContent = 'v' + APP_VERSION + (update ? ' → v' + update.info.version : '');
    version.title = update ? 'Update available. Tap to get it.' : 'Tap to check for updates';
    version.classList.toggle('update', !!update);
    banner.textContent = update ? update.info.message + ' Tap here to update.' : '';
    banner.hidden = !update;
  }
  async function lookForUpdate() {
    checkedAt = Date.now();
    const found = await updateInfo();
    showUpdate(found);
    return found;
  }
  async function offerUpdate() {
    if (!update) {
      say('Checking for updates…');
      try {
        const { info } = await lookForUpdate();
        if (!info.available) return say(info.message);
      } catch (e) { return say('Could not check: ' + e.message); }
    }
    say(update.info.message);
    if (canSelfUpdate(update.info)) return updateScreen();
    if (confirm(update.info.message + ' Get it now?')) await getUpdate(update);
  }
  // The extension installs its own update. Chrome wants a fresh click before it grants the folder.
  const canSelfUpdate = (info) => P.kind === 'extension' && !!info.asset && SelfUpdate.supported();
  // Lets the folder for one-click updates be picked and proven before there is an update.
  function folderCheck() {
    const status = h('p', { className: 'muted' });
    return h('div', {}, h('button', { onclick: async () => {
      try { await SelfUpdate.folder(); status.textContent = 'This folder is right. One-click updates will use it.'; }
      catch (e) { status.textContent = e.name === 'AbortError' ? 'No folder picked.' : e.message; }
    } }, 'Check update folder'), status);
  }
  function selfUpdateCard(info) {
    const status = h('p', { className: 'muted' });
    const button = h('button', { className: 'primary wide', onclick: async () => {
      button.disabled = true;
      try { await SelfUpdate.run(info.asset, info.version, (m) => { status.textContent = m; }); } catch (e) {
        button.disabled = false;
        status.textContent = e.name === 'AbortError' ? 'No folder chosen.' : 'Update failed: ' + e.message;
      }
    } }, 'Update now to v' + info.version);
    return h('div', {}, h('p', { className: 'muted' }, 'The first time, pick the folder Chrome loaded this extension from (chrome://extensions → Details → Loaded from). After that, one click updates it.'), button, status);
  }
  function updateScreen() {
    show(h('div', { className: 'card' }, h('button', { onclick: () => (data ? home() : lockScreen()) }, '← Back')),
      h('div', { className: 'card' }, h('h2', {}, 'Update'), h('p', {}, update.info.message), selfUpdateCard(update.info)));
  }

  // Look at start-up, then every hour, and when you come back to the app after an hour.
  const HOUR = 3600000;
  const quietCheck = () => lookForUpdate().catch(() => {}); // offline is not worth a message
  setInterval(quietCheck, HOUR);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - checkedAt >= HOUR) quietCheck(); });
  $('#verBtn').textContent = 'v' + APP_VERSION;
  $('#verBtn').onclick = offerUpdate;
  $('#banner').onclick = offerUpdate;

  async function checkUpdate(out) {
    out.replaceChildren(h('p', {}, 'Checking…'));
    try {
      const found = await lookForUpdate();
      const { portable, info } = found;
      if (!info.available) return out.replaceChildren(h('p', {}, info.message));
      if (canSelfUpdate(info)) return out.replaceChildren(h('p', {}, info.message), selfUpdateCard(info));
      const auto = P.kind === 'windows' && !portable;
      out.replaceChildren(...[h('p', {}, info.message), info.notes ? h('p', { className: 'muted' }, info.notes.slice(0, 600)) : null,
        h('button', { className: 'primary', onclick: () => getUpdate(found) }, auto ? 'Update and restart' : 'Download update'),
        P.kind === 'extension' ? h('p', { className: 'muted' }, 'Unzip over your extension folder, then press Reload on chrome://extensions.') : null].filter(Boolean));
    } catch (e) { out.replaceChildren(h('p', {}, 'Could not check: ' + e.message)); }
  }

  $('#addBtn').onclick = () => edit();
  $('#connectBtn').onclick = connectionsScreen;
  $('#syncBtn').onclick = () => doSync(false);
  $('#settingsBtn').onclick = settings;
  $('#logBtn').onclick = showLog;
  $('#lockBtn').onclick = lock;
  $('#logoutBtn').onclick = logout;

  P.store.get('auto').then(async (saved) => {
    Object.assign(auto, saved);
    // Done at start-up because an app cannot reliably run anything while it is being closed.
    if (auto.onClose && (await P.store.get(VKEY))) { P.bio.disable(); await P.store.set('dropGoogle', true); }
    lockScreen(true);
  });
  quietCheck();
})();
