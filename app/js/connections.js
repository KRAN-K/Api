// Pulls keys from other services: GitHub, Google Cloud and any service with a "list keys" address.
// Every reader returns { found: [{ provider, label, key, notes }], seen: [names without values], problems: [] }.
(function (g) {
  const json = (r) => { try { return JSON.parse(r.body) || {}; } catch { return {}; } };
  const result = () => ({ found: [], seen: [], problems: [] });
  const add = (out, e) => { if (e.key && !out.found.some((x) => x.key === e.key)) out.found.push(e); };
  const RISKY_FILE = /(^|\/)(\.env[^/]*|[^/]*secrets?[^/]*|[^/]*api[_-]?keys?[^/]*|config\.(json|ya?ml|js|ts|py|properties)|local\.properties|[^/]+\.(env|txt|ini))$/i;

  async function github(token, http, progress = () => {}) {
    const headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'ApiKeyVault' };
    const get = (path) => http({ url: 'https://api.github.com' + path, headers });
    const out = result();
    const repos = [];
    for (let page = 1; page <= 3; page++) {
      const r = await get(`/user/repos?per_page=100&affiliation=owner&sort=pushed&page=${page}`);
      if (r.status === 401) throw new Error('GitHub rejected the token');
      if (r.status !== 200) throw new Error('GitHub: ' + (json(r).message || 'HTTP ' + r.status));
      const list = json(r);
      repos.push(...list);
      if (list.length < 100) break;
    }
    let noAlerts = 0, noNames = 0;
    for (const [i, repo] of repos.entries()) {
      const name = repo.full_name;
      progress(`Reading ${name} (${i + 1} of ${repos.length})…`);
      // 1. Keys GitHub itself has flagged as exposed (these come with their value).
      const alerts = await get(`/repos/${name}/secret-scanning/alerts?state=open&per_page=100`);
      if (alerts.status === 200) {
        for (const a of json(alerts)) add(out, { provider: g.Tools.detect(a.secret || '') || 'custom', label: `${repo.name}: ${a.secret_type_display_name || a.secret_type}`, key: a.secret, notes: `EXPOSED in ${name} (GitHub secret alert #${a.number}). Replace this key.` });
      } else if (alerts.status !== 404) noAlerts++;
      // 2. Actions secrets: GitHub only ever gives the names.
      const secrets = await get(`/repos/${name}/actions/secrets?per_page=100`);
      if (secrets.status === 200) for (const s of json(secrets).secrets || []) out.seen.push(`${name} → ${s.name}`);
      else noNames++;
      // 3. Keys written into likely config files.
      const tree = await get(`/repos/${name}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`);
      if (tree.status !== 200) continue; // empty repository or no Contents permission
      const files = (json(tree).tree || []).filter((f) => f.type === 'blob' && f.size < 100000 && RISKY_FILE.test(f.path) && !/node_modules|(^|\/)dist\//.test(f.path)).slice(0, 15);
      for (const f of files) {
        const blob = await get(`/repos/${name}/git/blobs/${f.sha}`);
        if (blob.status !== 200) continue;
        const text = atob(String(json(blob).content || '').replace(/\s/g, ''));
        for (const e of g.Tools.fromText(text)) {
          if (!g.Tools.detect(e.key)) continue; // only values that really look like a provider's key
          add(out, { provider: e.provider, label: `${repo.name}: ${e.label || f.path}`, key: e.key, notes: `Written in ${name}/${f.path}. Anyone who can read the repo can read it.` });
        }
      }
    }
    if (!repos.length) out.problems.push('The token cannot see any repositories.');
    if (noAlerts) out.problems.push(`Secret alerts not readable in ${noAlerts} repo(s).`);
    if (noNames) out.problems.push(`Actions secret names not readable in ${noNames} repo(s).`);
    return out;
  }

  async function googleCloud(token, http, progress = () => {}) {
    const headers = { Authorization: 'Bearer ' + token };
    async function pages(url, field) {
      const all = [];
      let next = '';
      do {
        const r = await http({ url: url + (next ? (url.includes('?') ? '&' : '?') + 'pageToken=' + encodeURIComponent(next) : ''), headers });
        if (r.status !== 200) {
          const message = json(r).error?.message || 'HTTP ' + r.status;
          const err = new Error('Google: ' + message);
          err.setup = /has not been used|is disabled|insufficient.*scope/i.test(message);
          throw err;
        }
        all.push(...(json(r)[field] || []));
        next = json(r).nextPageToken || '';
      } while (next);
      return all;
    }
    const out = result();
    const projects = (await pages('https://cloudresourcemanager.googleapis.com/v1/projects', 'projects')).filter((p) => p.lifecycleState === 'ACTIVE');
    for (const [i, p] of projects.entries()) {
      progress(`Reading project ${p.name} (${i + 1} of ${projects.length})…`);
      try {
        for (const k of await pages(`https://apikeys.googleapis.com/v2/projects/${p.projectId}/locations/global/keys`, 'keys')) {
          const r = await http({ url: `https://apikeys.googleapis.com/v2/${k.name}/keyString`, headers });
          const label = `${p.name}: ${k.displayName || k.uid}`;
          if (r.status !== 200) { out.seen.push(label + ' (value not readable)'); continue; }
          const limits = k.restrictions || {};
          const apis = (limits.apiTargets || []).map((t) => t.service);
          const apps = [limits.browserKeyRestrictions && 'websites', limits.serverKeyRestrictions && 'IP addresses', limits.androidKeyRestrictions && 'Android apps', limits.iosKeyRestrictions && 'iOS apps'].filter(Boolean);
          add(out, {
            provider: !apis.length || apis.includes('generativelanguage.googleapis.com') ? 'gemini' : 'custom', label, key: json(r).keyString,
            notes: [`Google Cloud project ${p.projectId}`, `APIs: ${apis.length ? apis.join(', ') : 'not restricted'}`, `Apps: ${apps.length ? 'limited to ' + apps.join(', ') : 'not restricted'}`, k.createTime && 'Created ' + k.createTime.slice(0, 10)].filter(Boolean).join('. ')
          });
        }
      } catch (e) {
        if (e.setup) throw e;
        out.problems.push(`${p.name}: ${e.message}`);
      }
    }
    if (!projects.length) out.problems.push('This Google account has no Cloud projects.');
    return out;
  }

  // Any other service: fetch its "list keys" address and pick out names and values from the JSON.
  async function custom(conn, http) {
    const r = await http({ url: conn.url, headers: { [conn.header || 'Authorization']: (conn.prefix ?? 'Bearer ') + conn.key, Accept: 'application/json', 'User-Agent': 'ApiKeyVault' } });
    if (r.status !== 200) throw new Error(`${conn.label}: HTTP ${r.status}`);
    let body;
    try { body = JSON.parse(r.body); } catch { throw new Error(`${conn.label} did not reply with JSON`); }
    const out = result();
    (function walk(node, hint) {
      if (Array.isArray(node)) return node.forEach((n) => walk(n, hint));
      if (!node || typeof node !== 'object') return;
      const name = [node.name, node.label, node.display_name, node.displayName, node.title, node.id].find((v) => typeof v === 'string' && v) || hint;
      let hit = false;
      for (const [k, v] of Object.entries(node)) {
        if (/^(key|api_?key|token|secret|value|key_?string|access_?token)$/i.test(k) && typeof v === 'string' && /^\S{12,}$/.test(v) && !/[*•…]|\.\.\./.test(v)) {
          hit = true;
          add(out, { provider: g.Tools.detect(v) || 'custom', label: `${conn.label}: ${name || k}`, key: v, notes: 'From ' + conn.label });
        } else walk(v, k);
      }
      if (!hit && name && name !== hint && Object.values(node).every((v) => !v || typeof v !== 'object')) out.seen.push(`${conn.label} → ${name}`);
    })(body, '');
    return out;
  }

  g.Connections = { github, googleCloud, custom };
})(globalThis);
