// Looks at the latest GitHub release of the repo and picks the download for this platform.
(function (g) {
  const REPO = 'KRAN-K/api';
  const parts = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  function newer(a, b) {
    const x = parts(a), y = parts(b);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  }
  const pattern = { windows: /Setup.*\.exe$/i, portable: /Portable.*\.exe$/i, android: /\.apk$/i, extension: /extension.*\.zip$/i };

  async function check(http, current, kind) {
    const r = await http({ url: `https://api.github.com/repos/${REPO}/releases/latest`, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ApiKeyVault' } });
    if (r.status === 404) return { available: false, message: 'No releases published yet.' };
    if (r.status !== 200) throw new Error('GitHub replied HTTP ' + r.status);
    const rel = JSON.parse(r.body);
    const version = rel.tag_name.replace(/^v/i, '');
    if (!newer(version, current)) return { available: false, message: `You have the latest version (${current}).` };
    const asset = (rel.assets || []).find((a) => pattern[kind]?.test(a.name));
    return { available: true, version, notes: rel.body || '', url: asset ? asset.browser_download_url : rel.html_url, asset: asset ? { url: asset.browser_download_url, digest: asset.digest } : null, message: `Version ${version} is available (you have ${current}).` };
  }

  g.Updater = { check, newer };
})(globalThis);
