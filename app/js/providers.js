// How to test each provider's key and what limit details it is willing to reveal.
(function (g) {
  const json = (r) => { try { return JSON.parse(r.body) || {}; } catch { return {}; } };
  const bearer = (k) => ({ Authorization: 'Bearer ' + k });
  const show = (v) => (v === null || v === undefined ? 'none / unlimited' : String(v));

  function statusOf(r) {
    const s = r.status;
    if (s >= 200 && s < 300) return ['active', 'Key works'];
    if (s === 401) return ['invalid', 'Rejected: invalid, expired or revoked'];
    if (s === 402) return ['nocredit', 'Key is recognised but there is no credit'];
    if (s === 403) return ['limited', 'Refused: the key lacks permission for this check, or is blocked'];
    if (s === 429) return /insufficient_quota|credit|billing/i.test(r.body) ? ['nocredit', 'Out of quota or credit'] : ['ratelimited', 'Rate limited right now'];
    return ['unknown', 'Unexpected reply (HTTP ' + s + ')'];
  }

  const rateHeaders = (r) => Object.entries(r.headers || {}).filter(([k]) => /ratelimit|rate-limit|retry-after|token-expiration|oauth-scopes/.test(k));
  // Only the facts a service actually sent back.
  const facts = (pairs) => pairs.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]);
  const who = (r) => facts([['Organization', r.headers?.['openai-organization'] || r.headers?.['anthropic-organization-id']], ['Project', r.headers?.['openai-project']]]);
  const modelRows = (list) => (list.length ? [['Models available', String(list.length)], ['Models', list.slice(0, 15).join(', ') + (list.length > 15 ? ', …' : '')]] : []);
  const ids = (b) => (Array.isArray(b) ? b : b.data || []).map((m) => m.id).filter(Boolean);

  // OpenAI-style providers: list models; an optional deep check reads rate-limit headers.
  function compat(name, base, prefer, note, tokenField = 'max_tokens') {
    return {
      name, note, hosts: [base],
      async check(e, http, deep) {
        const r = await http({ url: base + '/models', headers: bearer(e.key) });
        const list = r.status === 200 ? ids(json(r)) : [];
        const out = { res: r, rows: [...modelRows(list), ...who(r)] };
        if (deep && r.status === 200) {
          const model = prefer.find((p) => list.includes(p));
          if (!model) { out.rows.push(['Deep check', 'Skipped: no suitable low-cost model found']); return out; }
          const c = await http({ url: base + '/chat/completions', method: 'POST', headers: { ...bearer(e.key), 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], [tokenField]: 16 }) });
          out.rows.push(['Deep check model', model], ...rateHeaders(c));
          if (c.status === 429 || c.status === 402) out.res = c;
          else if (c.status !== 200) out.rows.push(['Deep check reply', 'HTTP ' + c.status]);
        }
        return out;
      }
    };
  }

  const list = {
    openai: compat('OpenAI', 'https://api.openai.com/v1', ['gpt-4.1-nano', 'gpt-4o-mini', 'gpt-4.1-mini'], 'Rate limits show only with a deep check. Spend and billing limits are on the OpenAI dashboard.', 'max_completion_tokens'),
    anthropic: {
      name: 'Anthropic (Claude)', hosts: ['https://api.anthropic.com'],
      note: 'Rate limits show only with a deep check. Spend limits are in the Claude Console.',
      async check(e, http, deep) {
        const headers = { 'x-api-key': e.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
        const r = await http({ url: 'https://api.anthropic.com/v1/models', headers });
        const l = r.status === 200 ? ids(json(r)) : [];
        const out = { res: r, rows: [...modelRows(l), ...who(r)] };
        if (deep && l.length) {
          const model = l.find((m) => m.includes('haiku')) || l[l.length - 1];
          const c = await http({ url: 'https://api.anthropic.com/v1/messages', method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }) });
          out.rows.push(['Deep check model', model], ...rateHeaders(c));
          if (c.status === 429 || c.status === 402) out.res = c;
          else if (c.status === 400 && /credit balance/i.test(c.body)) out.res = { ...c, status: 402 };
        }
        return out;
      }
    },
    gemini: {
      name: 'Google Gemini', hosts: ['https://generativelanguage.googleapis.com'],
      note: 'Google does not report quota through the key. See quotas in AI Studio.',
      async check(e, http) {
        let r = await http({ url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', headers: { 'x-goog-api-key': e.key } });
        if (r.status === 400 && /API_KEY_INVALID|API key not valid|expired/i.test(r.body)) r = { ...r, status: 401 };
        const models = r.status === 200 ? json(r).models || [] : [];
        const rows = models.length ? [['Models available', String(models.length)]] : [];
        for (const m of models.filter((x) => /gemini/.test(x.name)).slice(0, 8)) rows.push([m.name.replace('models/', ''), `${m.inputTokenLimit} in / ${m.outputTokenLimit} out tokens`]);
        return { res: r, rows };
      }
    },
    xkiro: {
      name: 'xKiro', hosts: ['https://api.xkiro.com'], note: 'Balance, plan windows and free tokens are for the whole account, not just this key.',
      async check(e, http) {
        // /v1/models is public there, so only the usage call can tell whether a key works.
        const r = await http({ url: 'https://api.xkiro.com/v1/usage', headers: bearer(e.key) });
        const b = r.status === 200 ? json(r) : {};
        const limit = b.key_spend_limit;
        const windows = (b.windows || []).map((w) => [`Plan window (${w.kind})`, `${w.used_pct}% used` + (w.resets_at ? ', resets ' + new Date(w.resets_at).toLocaleString() : '')]);
        const rows = [...facts([['Plan', b.plan_name || b.plan], ['Wallet available (USD)', b.wallet?.available_usd], ['Free tokens left today', b.free_tokens?.remaining], ['Free tokens used today', b.free_tokens?.used_today], ['Key spend limit (USD)', limit?.cap_usd], ['Key spent (USD)', limit?.spent_usd], ['Subscription', b.subscription?.status], ['Plan period ends', b.subscription?.current_period_end?.slice(0, 10)]]), ...windows];
        return { res: limit?.exceeded ? { ...r, status: 402 } : r, rows };
      }
    },
    openrouter: {
      name: 'OpenRouter', hosts: ['https://openrouter.ai'], note: 'Reports credit limit and usage for this key.',
      async check(e, http) {
        const r = await http({ url: 'https://openrouter.ai/api/v1/key', headers: bearer(e.key) });
        const d = json(r).data;
        const rows = d ? [['Credit limit', show(d.limit)], ['Credit remaining', show(d.limit_remaining)], ['Used', show(d.usage)], ['Free tier', d.is_free_tier ? 'yes' : 'no'], ...facts([['Key name', d.label], ['Used today', d.usage_daily], ['Used this week', d.usage_weekly], ['Used this month', d.usage_monthly], ['Limit resets', d.limit_reset], ['Expires', d.expires_at], ['Management key', d.is_management_key ?? d.is_provisioning_key]])] : [];
        return { res: r, rows };
      }
    },
    groq: compat('Groq', 'https://api.groq.com/openai/v1', ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'], 'Rate limits show with a deep check.'),
    mistral: compat('Mistral', 'https://api.mistral.ai/v1', ['mistral-small-latest', 'ministral-8b-latest'], 'Rate limits show with a deep check.'),
    deepseek: {
      name: 'DeepSeek', hosts: ['https://api.deepseek.com'], note: 'Reports account balance.',
      async check(e, http) {
        const r = await http({ url: 'https://api.deepseek.com/user/balance', headers: bearer(e.key) });
        const b = json(r);
        const rows = (b.balance_infos || []).flatMap((x) => facts([['Balance ' + x.currency, x.total_balance], ['Granted ' + x.currency, x.granted_balance], ['Topped up ' + x.currency, x.topped_up_balance]]));
        return { res: r, rows: [...facts([['Balance usable', b.is_available]]), ...rows] };
      }
    },
    xai: {
      name: 'xAI (Grok)', hosts: ['https://api.x.ai'], note: 'Reports the key’s permissions and block flags.',
      async check(e, http) {
        const r = await http({ url: 'https://api.x.ai/v1/api-key', headers: bearer(e.key) });
        const b = json(r);
        const rows = r.status === 200 ? [['Permissions', (b.acls || []).join(', ')], ['Key blocked', b.api_key_blocked ? 'yes' : 'no'], ['Key disabled', b.api_key_disabled ? 'yes' : 'no'], ['Team blocked', b.team_blocked ? 'yes' : 'no'], ...facts([['Key name', b.name], ['Team', b.team_id], ['Created', b.create_time?.slice(0, 10)]])] : [];
        const blocked = b.api_key_blocked || b.api_key_disabled || b.team_blocked;
        return { res: blocked ? { ...r, status: 403 } : r, rows };
      }
    },
    together: compat('Together AI', 'https://api.together.xyz/v1', [], 'Limits are on the Together dashboard.'),
    cohere: {
      name: 'Cohere', hosts: ['https://api.cohere.com'], note: 'Limits are on the Cohere dashboard.',
      async check(e, http) {
        const r = await http({ url: 'https://api.cohere.com/v1/check-api-key', method: 'POST', headers: bearer(e.key) });
        const b = json(r);
        return { res: b.valid === false ? { ...r, status: 401 } : r, rows: facts([['Organization', b.organization_id], ['Owner', b.owner_id]]) };
      }
    },
    huggingface: {
      name: 'Hugging Face', hosts: ['https://huggingface.co'], note: 'Reports the token’s role.',
      async check(e, http) {
        const r = await http({ url: 'https://huggingface.co/api/whoami-v2', headers: bearer(e.key) });
        const b = json(r);
        return { res: r, rows: b.name ? [['Account', b.name], ['Token role', b.auth?.accessToken?.role || '?'], ...facts([['Token name', b.auth?.accessToken?.displayName], ['Full name', b.fullname], ['Email', b.email], ['Organizations', (b.orgs || []).map((o) => o.name).join(', ')]])] : [] };
      }
    },
    replicate: {
      name: 'Replicate', hosts: ['https://api.replicate.com'], note: 'Limits are on the Replicate dashboard.',
      async check(e, http) {
        const r = await http({ url: 'https://api.replicate.com/v1/account', headers: bearer(e.key) });
        const b = json(r);
        return { res: r, rows: b.username ? [['Account', b.username], ['Type', b.type], ...facts([['Name', b.name], ['Website', b.github_url]])] : [] };
      }
    },
    elevenlabs: {
      name: 'ElevenLabs', hosts: ['https://api.elevenlabs.io'], note: 'Reports plan and character limits.',
      async check(e, http) {
        const r = await http({ url: 'https://api.elevenlabs.io/v1/user/subscription', headers: { 'xi-api-key': e.key } });
        const b = json(r);
        const rows = r.status === 200 ? [['Plan', b.tier], ['Characters used', `${b.character_count} of ${b.character_limit}`], ['Resets', b.next_character_count_reset_unix ? new Date(b.next_character_count_reset_unix * 1000).toLocaleDateString() : '?'], ...facts([['Subscription', b.status], ['Voices', b.voice_limit !== undefined ? `${b.voice_slots_used ?? '?'} of ${b.voice_limit}` : undefined], ['Currency', b.currency?.toUpperCase()]])] : [];
        return { res: r, rows };
      }
    },
    github: {
      name: 'GitHub token', hosts: ['https://api.github.com'], note: 'Reports rate limit, scopes (classic tokens) and expiry date.',
      async check(e, http) {
        const r = await http({ url: 'https://api.github.com/user', headers: { ...bearer(e.key), Accept: 'application/vnd.github+json', 'User-Agent': 'ApiKeyVault' } });
        const b = json(r);
        const account = facts([['Account', b.login], ['Name', b.name], ['Email', b.email], ['Account type', b.type], ['Plan', b.plan?.name], ['Public repos', b.public_repos], ['Private repos', b.total_private_repos], ['Member since', b.created_at?.slice(0, 10)]]);
        return { res: r, rows: [...account, ...rateHeaders(r)] };
      }
    },
    stripe: {
      name: 'Stripe', hosts: ['https://api.stripe.com'], note: 'Restricted keys may be refused the balance check while still working.',
      async check(e, http) {
        const r = await http({ url: 'https://api.stripe.com/v1/balance', headers: bearer(e.key) });
        const b = json(r);
        const money = (list) => (list || []).map((x) => `${(x.amount / 100).toFixed(2)} ${x.currency.toUpperCase()}`).join(', ');
        return { res: r, rows: r.status === 200 ? [['Mode', b.livemode ? 'LIVE' : 'test'], ...facts([['Available', money(b.available)], ['Pending', money(b.pending)]])] : [] };
      }
    },
    custom: {
      name: 'Other / custom', hosts: [], note: 'Sends the key to the test address you enter, in the header you choose.',
      async check(e, http) {
        if (!e.testUrl) throw new Error('Add a test address to check this key');
        const r = await http({ url: e.testUrl, headers: { [e.header || 'Authorization']: (e.prefix ?? 'Bearer ') + e.key } });
        return { res: r, rows: rateHeaders(r) };
      }
    }
  };

  const providerFor = (e) => (/^sk-xt-/.test(e.key) && ['openai', 'custom'].includes(e.provider) ? 'xkiro' : e.provider);

  async function check(entry, http, deep) {
    const p = list[entry.provider] || list.custom;
    try {
      const { res, rows } = await p.check(entry, http, deep);
      const [status, message] = statusOf(res);
      const all = [...rows, ...rateHeaders(res).filter(([k]) => !rows.some((x) => x[0] === k))];
      return { at: Date.now(), status, message, rows: all.map(([k, v]) => [k, String(v)]) };
    } catch (err) {
      return { at: Date.now(), status: 'unknown', message: 'Could not check: ' + err.message, rows: [] };
    }
  }

  g.Providers = { list, check, statusOf, providerFor };
})(globalThis);
