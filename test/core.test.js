const test = require('node:test');
const assert = require('node:assert');
for (const f of ['vault', 'providers', 'sync', 'updater']) require(`../app/js/${f}.js`);
const { Vault, Providers, Sync, Updater } = globalThis;
const reply = (status, body = {}, headers = {}) => ({ status, body: JSON.stringify(body), headers });

test('vault round trip hides keys and rejects a wrong password', async () => {
  const s = await Vault.createSession('correct horse', null, 100000);
  const blob = await Vault.seal(s, { entries: [{ key: 'sk-secret' }] });
  assert.ok(!JSON.stringify(blob).includes('sk-secret'));
  assert.equal((await Vault.open('correct horse', blob)).value.entries[0].key, 'sk-secret');
  await assert.rejects(Vault.open('wrong', blob), /Wrong master password/);
});

test('merge: newest edit wins and deletions stick', () => {
  const a = [{ id: '1', key: 'old', createdAt: 1, updatedAt: 1 }, { id: '2', key: 'b', createdAt: 2, updatedAt: 2 }];
  const b = [{ id: '1', key: 'new', createdAt: 1, updatedAt: 5 }, Vault.tombstone(a[1], 9)];
  const m = Vault.merge(a, b);
  assert.equal(m[0].key, 'new');
  assert.ok(m[1].deleted && !m[1].key);
  assert.deepEqual(Vault.merge(b, a), m);
});

test('provider statuses', async () => {
  const run = (provider, r) => Providers.check({ provider, key: 'k' }, async () => r);
  assert.equal((await run('openai', reply(200, { data: [{ id: 'm' }] }))).status, 'active');
  assert.equal((await run('openai', reply(401))).status, 'invalid');
  assert.equal((await run('openai', reply(429, { error: 'insufficient_quota' }))).status, 'nocredit');
  assert.equal((await run('gemini', reply(400, { error: 'API_KEY_INVALID' }))).status, 'invalid');
  assert.equal((await run('cohere', reply(200, { valid: false }))).status, 'invalid');
  const or = await run('openrouter', reply(200, { data: { limit: 10, limit_remaining: 4, usage: 6 } }));
  assert.ok(or.rows.some(([k, v]) => k === 'Credit remaining' && v === '4'));
  const off = await Providers.check({ provider: 'openai', key: 'k' }, async () => { throw new Error('offline'); });
  assert.equal(off.status, 'unknown');
});

test('deep check collects rate limit headers', async () => {
  const r = await Providers.check({ provider: 'groq', key: 'k' }, async (req) =>
    req.url.endsWith('/models') ? reply(200, { data: [{ id: 'llama-3.1-8b-instant' }] }) : reply(200, {}, { 'x-ratelimit-remaining-requests': '99' }), true);
  assert.ok(r.rows.some(([k, v]) => k === 'x-ratelimit-remaining-requests' && v === '99'));
});

test('each provider only contacts its own host', async () => {
  for (const [id, p] of Object.entries(Providers.list)) {
    if (id === 'custom') continue;
    await Providers.check({ provider: id, key: 'k' }, async (req) => {
      assert.ok(p.hosts.some((h) => new URL(req.url).host === new URL(h).host), `${id} -> ${req.url}`);
      return reply(401);
    }, true);
  }
});

test('two devices sync through a fake Drive', async () => {
  let file = null;
  const http = async (req) => {
    if (req.url.includes('oauth2')) return reply(200, { access_token: 't' });
    if (req.url.includes('/upload/')) { file = req.body; return reply(200); }
    if (req.url.includes('alt=media')) return { status: 200, body: file, headers: {} };
    if (req.method === 'POST') return reply(200, { id: 'f1' });
    return reply(200, { files: file ? [{ id: 'f1' }] : [] });
  };
  const run = async (password, entries) => Sync.sync({ http, token: 't', password, session: await Vault.createSession(password, null, 100000), entries });
  await run('same password', [{ id: 'a', key: 'sk-a', createdAt: 1, updatedAt: 1 }]);
  const second = await run('same password', [{ id: 'b', key: 'sk-b', createdAt: 2, updatedAt: 2 }]);
  assert.deepEqual(second.map((e) => e.id), ['a', 'b']);
  assert.ok(!file.includes('sk-a'));
  const before = file;
  await assert.rejects(run('different', []), /different master password/);
  assert.equal(file, before);
});

test('updater picks the asset for the platform', async () => {
  assert.ok(Updater.newer('1.0.10', '1.0.9'));
  assert.ok(!Updater.newer('v1.0.0', '1.0.0'));
  const http = async () => reply(200, { tag_name: 'v1.1.0', assets: [{ name: 'ApiKeyVault-1.1.0.apk', browser_download_url: 'https://x/apk' }] });
  assert.equal((await Updater.check(http, '1.0.0', 'android')).url, 'https://x/apk');
});

test('app version matches package.json', () => {
  require('../app/js/version.js');
  assert.equal(globalThis.APP_VERSION, require('../package.json').version);
});

test('detects providers and round-trips .env', async () => {
  require('../app/js/tools.js');
  const { Tools } = globalThis;
  assert.equal(Tools.detect('sk-ant-abc'), 'anthropic');
  assert.equal(Tools.detect('sk-or-v1-abc'), 'openrouter');
  const text = Tools.toEnv([{ provider: 'openai', key: 'sk-1' }, { provider: 'openai', key: 'sk-2' }, { provider: 'custom', label: 'my app', key: "a b'c" }]);
  assert.match(text, /OPENAI_API_KEY_2=sk-2/);
  assert.match(text, /MY_APP_API_KEY=/);
  const back = Tools.fromEnv('export GROQ_API_KEY="gsk_x" # note\nPORT=3000\nOPENAI_API_KEY=sk-1');
  assert.deepEqual(back.map((e) => [e.provider, e.key]), [['groq', 'gsk_x'], ['openai', 'sk-1']]);
  assert.match(await Tools.curl({ provider: 'openai', key: 'sk-1' }), /^curl -i -H 'Authorization: Bearer sk-1'/);
});

test('Google unlock secret is stored, read and removed', async () => {
  const files = {};
  const http = async (req) => {
    const u = decodeURIComponent(req.url);
    const id = u.match(/files\/(\w+)/)?.[1];
    if (req.method === 'DELETE') { delete files[id]; return reply(204); }
    if (u.includes('/upload/')) { files[id] = req.body; return reply(200); }
    if (u.includes('alt=media')) return { status: 200, headers: {}, body: files[id] };
    if (req.method === 'POST') { files.u1 = ''; return reply(200, { id: 'u1' }); }
    return reply(200, { files: Object.keys(files).map((k) => ({ id: k })) });
  };
  assert.equal(await Sync.getUnlock(http, 't'), null);
  await Sync.setUnlock(http, 't', '482913');
  assert.equal(await Sync.getUnlock(http, 't'), '482913');
  await Sync.setUnlock(http, 't', null);
  assert.equal(await Sync.getUnlock(http, 't'), null);
});

test('reads keys out of a plain text file', () => {
  const found = globalThis.Tools.fromText([
    'My keys', '', 'OpenAI work: sk-proj-abcdefgh12345678', 'expires 2027-03-01', 'note: tier 2', '',
    'Claude', 'sk-ant-api03-zzzzzzzzzzzz', '', 'ElevenLabs key: 0123456789abcdef0123', 'Website: https://example.com/path/to/page',
    'GITHUB_TOKEN=ghp_abcdefgh12345678', 'a task-management-system-overview'
  ].join('\r\n'));
  assert.deepEqual(found.map((e) => e.provider), ['openai', 'anthropic', 'elevenlabs', 'github']);
  assert.deepEqual([found[0].label, found[0].expires, found[0].notes, found[1].label], ['OpenAI work', '2027-03-01', 'tier 2', 'Claude']);
});

test('GitHub connection finds exposed keys, file keys and secret names', async () => {
  require('../app/js/connections.js');
  const http = async ({ url }) => {
    assert.equal(new URL(url).host, 'api.github.com');
    if (url.includes('/user/repos')) return reply(200, [{ full_name: 'me/app', name: 'app', default_branch: 'main' }]);
    if (url.includes('secret-scanning')) return reply(200, [{ number: 1, secret: 'sk-ant-exposed000000', secret_type: 'x' }]);
    if (url.includes('actions/secrets')) return reply(200, { secrets: [{ name: 'DEPLOY_KEY' }] });
    if (url.includes('git/trees')) return reply(200, { tree: [{ type: 'blob', path: '.env', size: 50, sha: 'a' }, { type: 'blob', path: 'src/main.c', size: 5, sha: 'b' }] });
    assert.ok(url.endsWith('/blobs/a'), url);
    return reply(200, { content: btoa('GROQ_API_KEY=gsk_fromfile0000\nPASSWORD_SECRET=notaproviderkey') });
  };
  const out = await globalThis.Connections.github('t', http);
  assert.deepEqual(out.found.map((e) => e.key), ['sk-ant-exposed000000', 'gsk_fromfile0000']);
  assert.deepEqual(out.seen, ['me/app → DEPLOY_KEY']);
});

test('Google Cloud connection reads key values and restrictions', async () => {
  const http = async ({ url }) => {
    if (url.includes('cloudresourcemanager')) return reply(200, { projects: [{ projectId: 'p1', name: 'One', lifecycleState: 'ACTIVE' }] });
    if (url.endsWith('/keyString')) return reply(200, { keyString: url.includes('k1') ? 'AIzaGemini0000000' : 'AIzaMaps000000000' });
    return reply(200, { keys: [{ name: 'projects/1/locations/global/keys/k1', displayName: 'ai' }, { name: 'projects/1/locations/global/keys/k2', displayName: 'maps', restrictions: { apiTargets: [{ service: 'maps.googleapis.com' }] } }] });
  };
  const out = await globalThis.Connections.googleCloud('t', http);
  assert.deepEqual(out.found.map((e) => [e.label, e.provider]), [['One: ai', 'gemini'], ['One: maps', 'custom']]);
  await assert.rejects(globalThis.Connections.googleCloud('t', async () => reply(403, { error: { message: 'API Keys API has not been used' } })), /has not been used/);
});

test('custom connection reads names and full values, not masked ones', async () => {
  const http = async () => reply(200, { data: [{ name: 'prod', key: 'abcdef0123456789' }, { name: 'masked', key: 'sk-...abcd1234' }] });
  const out = await globalThis.Connections.custom({ label: 'Svc', url: 'https://x.test/keys', key: 't' }, http);
  assert.deepEqual(out.found.map((e) => e.label), ['Svc: prod']);
  assert.deepEqual(out.seen, ['Svc → masked']);
});

test('expiry dates and renew links', () => {
  const { Tools } = globalThis;
  assert.equal(Tools.expiryFrom({ rows: [['github-authentication-token-expiration', '2027-01-28 07:00:00 UTC']] }), '2027-01-28');
  assert.equal(Tools.expiryFrom({ rows: [['Plan', 'free']] }), null);
  assert.match(Tools.renewUrl({ provider: 'github', key: 'github_pat_x' }), /personal-access-tokens$/);
  assert.equal(Tools.renewUrl({ provider: 'custom', key: 'k' }), null);
});

test('self-update: unzips a release and refuses a wrong one', async () => {
  require('../app/js/selfupdate.js');
  // Build the zip here: the Windows build machine has no zip command.
  const zlib = require('zlib');
  const zip = (entries) => {
    const local = [], central = [];
    let at = 0;
    for (const [name, content] of entries) {
      const data = zlib.deflateRawSync(content), n = Buffer.from(name);
      const l = Buffer.alloc(30), c = Buffer.alloc(46);
      l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt16LE(n.length, 26);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
      local.push(l, n, data); central.push(c, n);
      at += 30 + n.length + data.length;
    }
    const size = central.reduce((t, x) => t + x.length, 0), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
    return new Uint8Array(Buffer.concat([...local, ...central, end]));
  };
  const bytes = zip([['manifest.json', JSON.stringify({ version: '9.0.0', key: 'k' })], ['js/a.js', 'let a = 1;\n'.repeat(200)]]);
  const digest = 'sha256:' + require('crypto').createHash('sha256').update(bytes).digest('hex');
  const files = await globalThis.SelfUpdate.unpack(bytes, { digest, version: '9.0.0', key: 'k' });
  assert.equal(new TextDecoder().decode(files.get('js/a.js')), 'let a = 1;\n'.repeat(200));
  await assert.rejects(globalThis.SelfUpdate.unpack(bytes, { digest: 'sha256:00', version: '9.0.0', key: 'k' }), /checksum/);
  await assert.rejects(globalThis.SelfUpdate.unpack(bytes, { digest, version: '9.0.0', key: 'other' }), /not this extension/);
});

test('xKiro keys are not mistaken for OpenAI ones', async () => {
  const { Tools, Providers } = globalThis;
  assert.equal(Tools.detect('sk-xt-abc'), 'xkiro');
  assert.equal(Providers.providerFor({ provider: 'openai', key: 'sk-xt-abc' }), 'xkiro');
  assert.equal(Providers.providerFor({ provider: 'openai', key: 'sk-proj-abc' }), 'openai');
  let url;
  const out = await Providers.check({ provider: 'xkiro', key: 'sk-xt-abc' }, async (r) => { url = r.url; return { status: 200, headers: {}, body: JSON.stringify({ wallet: { available_usd: '0.000000' }, free_tokens: { remaining: 5 }, windows: [] }) }; });
  assert.equal(url, 'https://api.xkiro.com/v1/usage');
  assert.equal(out.status, 'active');
});

test('update folder check says what is wrong', async () => {
  require('../app/js/selfupdate.js');
  const had = globalThis.chrome;
  globalThis.chrome = { runtime: { getManifest: () => ({ key: 'k', version: '2.0.0' }) } };
  const dir = (manifest) => ({ name: 'ext', getFileHandle: async () => {
    if (!manifest) throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
    return { getFile: async () => ({ text: async () => JSON.stringify(manifest) }) };
  } });
  try {
    const why = (m) => globalThis.SelfUpdate.folderProblem(dir(m));
    assert.match(await why(null), /manifest\.json.*NotFoundError/);
    assert.match(await why({ key: 'other' }), /different extension/);
    assert.match(await why({ key: 'k', version: '1.0.0' }), /holds version 1\.0\.0/);
  } finally { globalThis.chrome = had; }
});

test('keys are recognised by address and never sent elsewhere on a guess', () => {
  const f = (e) => Providers.providerFor({ provider: 'custom', key: 'sk-xt-1', ...e });
  assert.equal(f({}), 'xkiro');
  assert.equal(f({ testUrl: 'https://xfield.cloud.brutal.ai/api/v1/key' }), 'brutal');
  assert.equal(f({ label: 'https://xfield.cloud.brutal.ai/console/keys' }), 'brutal');
  assert.equal(f({ testUrl: 'https://api.example.com/me' }), 'custom');
  assert.equal(f({ label: 'https://notvenice.ai/' }), 'custom');
  assert.equal(f({ key: 'k', label: 'https://venice.ai/' }), 'venice');
});

test('only free chat models are listed, and keys are left out', async () => {
  const data = [{ id: 'a:free' }, { id: 'b', access_tier: 'paid' }, { id: 'c', access_tier: 'free' }, { id: 'd', modality: 'image', pricing: { prompt: '0', completion: '0' } }, { id: 'e', pricing: { prompt: '0', completion: '0' } }, { id: 'f', pricing: { prompt: '0.1', completion: '0' } }];
  const free = await Providers.freeModels({ provider: 'openrouter', key: 'k' }, async (req) => { assert.deepEqual(req.headers, {}); return reply(200, { data }); });
  assert.deepEqual(free.ids, ['a:free', 'c', 'e']);
  const none = await Providers.freeModels({ provider: 'aimlapi', key: 'k' }, async () => reply(200, { data: [{ id: 'x' }] }));
  assert.deepEqual([none.ids, none.known], [[], false]);
  const report = JSON.stringify(Providers.freeReport([{ provider: 'openrouter', key: 'sk-secret', free }]));
  assert.ok(report.includes('a:free') && !report.includes('sk-secret'));
});

test('a Laxgate card saved under its page address is recognised', () => {
  assert.equal(Providers.providerFor({ provider: 'custom', label: 'https://console.laxgate.com/api-keys', key: 'k' }), 'laxgate');
});

test('OrcaRouter keys are recognised and its free names are picked out', async () => {
  assert.equal(Providers.providerFor({ provider: 'custom', label: 'OrcaRouter', key: 'sk-orca-1' }), 'orcarouter');
  const data = [{ id: 'orcarouter/free' }, { id: 'z-ai/glm-5.3-flash-free' }, { id: 'openai/gpt-4o' }, { id: 'carefree' }];
  const free = await Providers.freeModels({ provider: 'orcarouter', key: 'k' }, async () => reply(200, { data }));
  assert.deepEqual(free.ids, ['orcarouter/free', 'z-ai/glm-5.3-flash-free']);
});
