// Developer helpers: provider detection, .env import/export and curl commands.
(function (g) {
  const ENV = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY', groq: 'GROQ_API_KEY', mistral: 'MISTRAL_API_KEY', deepseek: 'DEEPSEEK_API_KEY', xai: 'XAI_API_KEY', together: 'TOGETHER_API_KEY', cohere: 'COHERE_API_KEY', huggingface: 'HF_TOKEN', replicate: 'REPLICATE_API_TOKEN', elevenlabs: 'ELEVENLABS_API_KEY', github: 'GITHUB_TOKEN', stripe: 'STRIPE_SECRET_KEY' };
  const PREFIX = [[/^sk-ant-/, 'anthropic'], [/^sk-or-/, 'openrouter'], [/^sk-/, 'openai'], [/^AIza/, 'gemini'], [/^gsk_/, 'groq'], [/^xai-/, 'xai'], [/^hf_/, 'huggingface'], [/^r8_/, 'replicate'], [/^(gh[pousr]_|github_pat_)/, 'github'], [/^(sk|rk)_(live|test)_/, 'stripe']];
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

  // The same request the Test button sends, written as a curl command.
  async function curl(entry) {
    let req;
    await g.Providers.check(entry, async (r) => { req = req || r; return { status: 401, headers: {}, body: '' }; });
    if (!req) throw new Error('Add a test address first');
    const sq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
    return ['curl -i', req.method && req.method !== 'GET' ? '-X ' + req.method : '', ...Object.entries(req.headers || {}).filter(([k]) => !/dangerous/.test(k)).map(([k, v]) => '-H ' + sq(`${k}: ${v}`)), sq(req.url)].filter(Boolean).join(' ');
  }

  g.Tools = { detect, envName, toEnv, fromEnv, curl };
})(globalThis);
