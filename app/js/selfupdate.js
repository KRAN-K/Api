// Updates the Chrome extension in place: downloads the release zip from GitHub, checks its
// SHA-256, writes the files into the folder Chrome loaded the extension from, then reloads.
(function (g) {
  const u32 = (v, o) => v.getUint32(o, true), u16 = (v, o) => v.getUint16(o, true);
  const text = new TextDecoder();

  async function unzip(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    while (end >= 0 && u32(v, end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('The download is not a zip file.');
    const files = new Map();
    for (let i = 0, p = u32(v, end + 16); i < u16(v, end + 10); i++) {
      const method = u16(v, p + 10), size = u32(v, p + 20), nameLen = u16(v, p + 28), local = u32(v, p + 42);
      const name = text.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + u16(v, p + 30) + u16(v, p + 32);
      if (name.endsWith('/')) continue;
      if (/^\/|\\|:|(^|\/)\.\.?(\/|$)/.test(name)) throw new Error('The zip holds an unsafe file name.');
      const start = local + 30 + u16(v, local + 26) + u16(v, local + 28);
      const raw = bytes.subarray(start, start + size);
      if (method !== 0 && method !== 8) throw new Error('The zip uses an unsupported format.');
      files.set(name, method === 0 ? raw
        : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
    }
    return files;
  }

  async function sha256(bytes) {
    const d = await g.crypto.subtle.digest('SHA-256', bytes);
    return 'sha256:' + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Checks the download is the release we asked for before anything is written.
  async function unpack(bytes, { digest, version, key }) {
    if (!digest || (await sha256(bytes)) !== digest) throw new Error('The download did not match GitHub’s checksum. Nothing was changed.');
    const files = await unzip(bytes);
    const manifest = JSON.parse(text.decode(files.get('manifest.json') || new Uint8Array()) || 'null');
    if (!manifest || manifest.version !== version || manifest.key !== key) throw new Error('The download is not this extension. Nothing was changed.');
    return files;
  }

  async function write(dir, name, content) {
    const parts = name.split('/'), file = parts.pop();
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
    const out = await (await dir.getFileHandle(file, { create: true })).createWritable();
    await out.write(content);
    await out.close();
  }

  // manifest.json goes last, so a half-finished update still loads as the old version.
  async function writeAll(dir, files) {
    for (const [name, content] of files) if (name !== 'manifest.json') await write(dir, name, content);
    await write(dir, 'manifest.json', files.get('manifest.json'));
  }

  // A file handle can only be kept between visits in IndexedDB.
  function db(mode, run) {
    return new Promise((resolve, reject) => {
      const open = g.indexedDB.open('selfupdate', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', mode);
        let req;
        try { req = run(tx.objectStore('kv')); } catch (e) { open.result.close(); return reject(e); }
        tx.oncomplete = () => { open.result.close(); resolve(req.result); };
        tx.onerror = () => { open.result.close(); reject(tx.error); };
      };
    });
  }

  // Says why a folder is not the one Chrome is running from, or '' if it is. The proof is that
  // a file written there can be read at the extension's own address.
  async function folderProblem(dir) {
    const here = g.chrome.runtime.getManifest(), at = `“${dir.name}”`;
    let found;
    try { found = JSON.parse(await (await (await dir.getFileHandle('manifest.json')).getFile()).text()); }
    catch (e) { return `Could not read manifest.json in ${at} (${e.name}). Pick the folder that has manifest.json directly inside it.`; }
    if (found.key !== here.key) return `${at} holds a different extension.`;
    if (found.version !== here.version) return `${at} holds version ${found.version}, but Chrome is running ${here.version}. It is another copy.`;
    const name = 'update-check.txt', mark = g.crypto.randomUUID();
    try {
      try { await write(dir, name, mark); } catch (e) { return `Chrome could not write in ${at}: ${e.name}: ${e.message}`; }
      const res = await fetch(g.chrome.runtime.getURL(name), { cache: 'no-store' });
      return (await res.text()) === mark ? '' : `${at} is a copy, not the folder Chrome loaded.`;
    } catch (e) {
      return `A test file written to ${at} could not be read back (${e.message}). Chrome probably loaded another copy.`;
    } finally { await dir.removeEntry(name).catch(() => {}); }
  }

  // Must be called straight from a click: Chrome only asks for folder access then.
  async function folder() {
    let dir = await db('readonly', (s) => s.get('folder')).catch(() => null);
    if (dir && (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('Permission for the folder was declined.');
    if (dir && !(await folderProblem(dir))) return dir;
    dir = await g.showDirectoryPicker({ id: 'extension', mode: 'readwrite' });
    const problem = await folderProblem(dir);
    if (problem) throw new Error(problem + ' “Loaded from” under Details on chrome://extensions shows the right one.');
    await db('readwrite', (s) => s.put(dir, 'folder')).catch(() => {}); // worst case it asks again next time
    return dir;
  }

  async function run(asset, version, say) {
    const dir = await folder();
    say('Downloading update…');
    const res = await fetch(asset.url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error('Download failed: HTTP ' + res.status);
    const files = await unpack(new Uint8Array(await res.arrayBuffer()), { digest: asset.digest, version, key: g.chrome.runtime.getManifest().key });
    say('Installing…');
    await writeAll(dir, files);
    await g.chrome.storage.local.set({ reopenAfterUpdate: true });
    g.chrome.runtime.reload();
  }

  const supported = () => !!(g.showDirectoryPicker && g.chrome?.runtime?.reload);
  g.SelfUpdate = { run, folder, folderProblem, supported, unzip, unpack, writeAll };
})(globalThis);
