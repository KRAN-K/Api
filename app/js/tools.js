// Developer helpers: provider detection, .env import/export and curl commands.
(function (g) {
  const ENV = { openai: 'OPENAI_API_KEY', xkiro: 'XKIRO_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY', orcarouter: 'ORCAROUTER_API_KEY', laxgate: 'LAXGATE_API_KEY', groq: 'GROQ_API_KEY', mistral: 'MISTRAL_API_KEY', deepseek: 'DEEPSEEK_API_KEY', xai: 'XAI_API_KEY', together: 'TOGETHER_API_KEY', cohere: 'COHERE_API_KEY', huggingface: 'HF_TOKEN', replicate: 'REPLICATE_API_TOKEN', elevenlabs: 'ELEVENLABS_API_KEY', github: 'GITHUB_TOKEN', stripe: 'STRIPE_SECRET_KEY' };
  const PREFIX = [[/^sk-ant-/, 'anthropic'], [/^sk-or-/, 'openrouter'], [/^sk-xt-/, 'xkiro'], [/^sk-orca-/, 'orcarouter'], [/^sk-/, 'openai'], [/^AIza/, 'gemini'], [/^gsk_/, 'groq'], [/^xai-/, 'xai'], [/^hf_/, 'huggingface'], [/^r8_/, 'replicate'], [/^(gh[pousr]_|github_pat_)/, 'github'], [/^(sk|rk)_(live|test)_/, 'stripe']];
  const detect = (key) => PREFIX.find(([re]) => re.test(key.trim()))?.[1] || null;

  const envName = (e) => ENV[e.provider] || ((e.label || 'CUSTOM').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, '_$1') || 'CUSTOM') + '_API_KEY';
  const quote = (v) => (/^[\w.\-:/+=]+$/.test(v) ? v : "'" + v.replace(/'/g, "'\\''") + "'");

  function toEnv(entries) {
    const used = {};
    return entries.map((e) => {
      const base = envName(e);
      used[base] = (used[base] || 0) + 1;
      return `${used[base] > 1 ? base + '_' + used[base] : base}=${quote(e.key)}`;
    }).join('\n');
  }

  // Reads NAME=value lines. Only names that look like secrets, or values with a known prefix, are taken.
  function fromEnv(text) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let value = m[2];
      const q = value.match(/^(["'])(.*?)\1/);
      value = q ? q[2] : value.replace(/\s+#.*$/, '');
      const byName = Object.keys(ENV).find((p) => m[1] === ENV[p] || m[1].startsWith(ENV[p] + '_'));
      const provider = byName || detect(value);
      if (value && (provider || /KEY|TOKEN|SECRET/i.test(m[1]))) out.push({ provider: provider || 'custom', label: m[1], key: value });
    }
    return out;
  }

  const TOKEN = /(?<![A-Za-z0-9_-])(?:sk-|AIza|gsk_|xai-|hf_|r8_|gh[pousr]_|github_pat_|(?:sk|rk)_(?:live|test)_)[A-Za-z0-9_-]{8,}/g;
  const NAMES = [[/xkiro/i, 'xkiro'], [/anthropic|claude/i, 'anthropic'], [/openrouter/i, 'openrouter'], [/openai|chatgpt/i, 'openai'], [/gemini/i, 'gemini'], [/groq/i, 'groq'], [/mistral/i, 'mistral'], [/deepseek/i, 'deepseek'], [/\bxai\b|grok/i, 'xai'], [/together/i, 'together'], [/cohere/i, 'cohere'], [/hugging ?face/i, 'huggingface'], [/replicate/i, 'replicate'], [/elevenlabs|eleven labs/i, 'elevenlabs'], [/github/i, 'github'], [/stripe/i, 'stripe']];
  const byName = (text) => NAMES.find(([re]) => re.test(text))?.[1];
  const tidy = (t) => t.replace(/^[\s#*>\-•\d.)]+(?=\D)/, '').replace(/[\s:=\-–|,"'`(]+$/, '').trim().slice(0, 80);

  // Turns any text file (.txt, .env, pasted notes) into key records.
  function fromText(text) {
    const out = [];
    let heading = '', last = null;
    const add = (e) => { if (!out.some((x) => x.key === e.key)) out.push((last = e)); };
    for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      if (!line.trim()) { heading = ''; continue; }
      const expiry = line.match(/expir\w*\D{0,12}(\d{4}-\d{2}-\d{2})/i);
      if (expiry && last) { last.expires = expiry[1]; continue; }
      const note = line.match(/^\s*(?:notes?|limits?|plan)\s*[:=]\s*(.+)$/i);
      if (note && last) { last.notes = [last.notes, note[1].trim()].filter(Boolean).join('; '); continue; }
      const env = fromEnv(line);
      if (env.length) { env.forEach(add); heading = ''; continue; }
      const tokens = line.match(TOKEN);
      if (tokens) {
        const before = tidy(line.slice(0, line.indexOf(tokens[0])));
        const label = before || heading;
        for (const key of tokens) {
          let provider = detect(key);
          if (provider === 'openai') provider = byName(label) || provider; // several services use sk-
          add({ provider, label, key });
        }
        continue;
      }
      // "Some service key: abc123..." with no recognisable prefix
      const pair = line.match(/^(.{2,60}?)\s*[:=]\s*["']?([A-Za-z0-9_\-.+/=]{16,})["']?\s*$/);
      const label = pair && tidy(pair[1]);
      if (pair && !/^https?$/i.test(label) && !/^\/\//.test(pair[2]) && (byName(label) || /key|token|secret/i.test(label))) add({ provider: byName(label) || 'custom', label, key: pair[2] });
      else heading = tidy(line);
    }
    return out;
  }

  // The same request the Test button sends, written as a curl command.
  async function curl(entry) {
    let req;
    await g.Providers.check(entry, async (r) => { req = req || r; return { status: 401, headers: {}, body: '' }; });
    if (!req) throw new Error('Add a test address first');
    const sq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
    return ['curl -i', req.method && req.method !== 'GET' ? '-X ' + req.method : '', ...Object.entries(req.headers || {}).filter(([k]) => !/dangerous/.test(k)).map(([k, v]) => '-H ' + sq(`${k}: ${v}`)), sq(req.url)].filter(Boolean).join(' ');
  }

  const KINDS = [[/^sk-ant-admin/, 'Anthropic admin key'], [/^sk-ant-/, 'Anthropic API key'], [/^sk-or-/, 'OpenRouter key'], [/^sk-xt-/, 'xKiro key'], [/^sk-proj-/, 'OpenAI project key'], [/^sk-svcacct-/, 'OpenAI service account key'], [/^sk-admin-/, 'OpenAI admin key'], [/^github_pat_/, 'GitHub fine-grained token'], [/^ghp_/, 'GitHub classic token'], [/^gh[ousr]_/, 'GitHub app token'], [/^sk_live_/, 'Stripe LIVE secret key'], [/^sk_test_/, 'Stripe test secret key'], [/^rk_(live|test)_/, 'Stripe restricted key'], [/^AIza/, 'Google API key'], [/^gsk_/, 'Groq key'], [/^xai-/, 'xAI key'], [/^hf_/, 'Hugging Face token'], [/^r8_/, 'Replicate token']];
  const PAGES = { xkiro: 'https://xkiro.com/dashboard/api/keys', openai: 'https://platform.openai.com/api-keys', anthropic: 'https://console.anthropic.com/settings/keys', gemini: 'https://aistudio.google.com/apikey', openrouter: 'https://openrouter.ai/settings/keys', groq: 'https://console.groq.com/keys', mistral: 'https://console.mistral.ai/api-keys', deepseek: 'https://platform.deepseek.com/api_keys', xai: 'https://console.x.ai', together: 'https://api.together.xyz/settings/api-keys', cohere: 'https://dashboard.cohere.com/api-keys', huggingface: 'https://huggingface.co/settings/tokens', replicate: 'https://replicate.com/account/api-tokens', elevenlabs: 'https://elevenlabs.io/app/settings/api-keys', github: 'https://github.com/settings/tokens', stripe: 'https://dashboard.stripe.com/apikeys' };

  // What can be said about a key without sending it anywhere.
  function about(e) {
    const date = (t) => (t ? new Date(t).toLocaleDateString() : null);
    const days = e.expires ? Math.ceil((Date.parse(e.expires) - Date.now()) / 86400000) : null;
    return [
      ['Key type', KINDS.find(([re]) => re.test(e.key))?.[1]],
      ['Variable name', envName(e)],
      ['Length', e.key.length + ' characters'],
      ['Ends with', e.key.length > 10 ? e.key.slice(-4) : null],
      ['Added', date(e.createdAt)],
      ['Last changed', date(e.updatedAt)],
      ['Expires', e.expires ? `${e.expires} (${days < 0 ? 'past' : days + ' days left'})` : null]
    ].filter(([, v]) => v);
  }

  // Where a key's expiry is changed. GitHub keeps its two token types on different pages.
  const renewUrl = (e) => (e.provider === 'github' && /^github_pat_/.test(e.key) ? 'https://github.com/settings/personal-access-tokens' : PAGES[e.provider] || null);

  // The expiry date a service reported during a test, as YYYY-MM-DD.
  function expiryFrom(check) {
    const row = check?.rows?.find(([k]) => k === 'github-authentication-token-expiration' || k === 'Expires');
    return row?.[1].match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
  }

  g.Tools = { about, renewUrl, expiryFrom, detect, envName, toEnv, fromEnv, fromText, curl };
})(globalThis);
