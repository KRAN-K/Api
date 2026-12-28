// Encryption (PBKDF2-SHA256 + AES-256-GCM) and record merging.
(function (g) {
  const ITER = 600000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  async function derive(password, salt, iter) {
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function createSession(password, saltB64, iter = ITER) {
    const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
    return { salt: b64(salt), iter, key: await derive(password, salt, iter) };
  }

  async function seal(session, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, session.key, enc.encode(JSON.stringify(obj)));
    return { v: 1, salt: session.salt, iter: session.iter, iv: b64(iv), data: b64(new Uint8Array(data)) };
  }

  async function open(password, blob, session) {
    if (!blob || blob.v !== 1 || !blob.salt || !blob.data) throw new Error('Not a vault file');
    if (!(blob.iter >= 100000 && blob.iter <= 5000000)) throw new Error('Unsupported vault settings');
    const s = session && session.salt === blob.salt && session.iter === blob.iter ? session : await createSession(password, blob.salt, blob.iter);
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, s.key, unb64(blob.data));
    } catch {
      throw new Error('Wrong master password');
    }
    return { session: s, value: JSON.parse(dec.decode(plain)) };
  }

  // Newest edit wins per key; the newest test result is kept independently of edits.
  function merge(a, b) {
    const out = new Map();
    for (const e of [...(a || []), ...(b || [])]) {
      const cur = out.get(e.id);
      if (!cur) { out.set(e.id, { ...e }); continue; }
      const win = (e.updatedAt || 0) > (cur.updatedAt || 0) ? e : cur;
      const other = win === e ? cur : e;
      const next = { ...win };
      if (!next.deleted && other.lastCheck && (!next.lastCheck || other.lastCheck.at > next.lastCheck.at) && other.key === next.key) next.lastCheck = other.lastCheck;
      out.set(e.id, next);
    }
    return [...out.values()].sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0) || x.id.localeCompare(y.id));
  }

  const tombstone = (e, now = Date.now()) => ({ id: e.id, deleted: true, createdAt: e.createdAt, updatedAt: now });

  g.Vault = { createSession, seal, open, merge, tombstone };
})(globalThis);
