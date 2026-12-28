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
  const google = { clientId: 'c', clientSecret: 's', refreshToken: 'r' };
  const run = async (password, entries) => Sync.sync({ http, google, password, session: await Vault.createSession(password, null, 100000), entries });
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
