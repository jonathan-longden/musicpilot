// Song maker: downloads and sets up everything the free, local song engine needs, on first use of "Make a song".
// Everything goes into the app's own data folder (…\AppData\Roaming\MusicPilot AI\song-engine). Nothing is installed
// system-wide, nothing needs a terminal, and every download is pinned and checksummed in engine/manifest-win.json.
// Downloads resume where they stopped (HTTP Range), are checked with SHA-256, and are retried a few times.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ENGINE_LAYOUT = 1;
// imports everything the runner needs, one by one, so a failure names the culprit
const CHECK_SCRIPT = [
  'import importlib, sys, traceback', 'bad = []',
  "for m in ['torch', 'torchaudio', 'numpy', 'soundfile', 'transformers', 'diffusers', 'torchao', 'loguru', 'einops', 'acestep.handler', 'acestep.llm_inference', 'acestep.inference']:",
  '    try: importlib.import_module(m)', '    except Exception: bad.append(m); traceback.print_exc()',
  'import torch; print("torch", torch.__version__, "cuda", torch.cuda.is_available())',
  'sys.exit(1 if bad else 0)',
].join('\n');   // bump if the folder layout or runner changes in a way that needs a fresh set-up

function manifestFor(platform = process.platform) {
  const f = path.join(__dirname, '..', '..', 'engine', platform === 'win32' ? 'manifest-win.json' : 'manifest-linux.json');
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

class EngineError extends Error { constructor(plain, detail) { super(plain); this.plain = plain; this.detail = detail || ''; } }

function plainError(e) {
  if (e instanceof EngineError) return e;
  const m = String((e && (e.code || '') + ' ' + (e.message || '')) || e);
  if (/ENOSPC/.test(m)) return new EngineError('Your drive is full. Free up some space (the song engine needs about 15 GB) and press Try again.', m);
  if (/EACCES|EPERM|EBUSY/.test(m)) return new EngineError('Windows would not let MusicPilot write to its own folder (maybe antivirus or a file in use). Restart MusicPilot and press Try again.', m);
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|fetch failed|network|socket|ERR_INTERNET|ERR_NAME|ERR_CONNECTION|terminated/i.test(m)) return new EngineError("The download stopped because the internet connection dropped. Press Try again: it carries on from where it stopped.", m);
  if (/aborted|AbortError/i.test(m)) return new EngineError('Download paused. Press Try again to carry on.', m);
  return new EngineError('Setting up the song engine went wrong. Press Try again; if it keeps happening, send Claude the details below.', m);
}

function getFetch() {
  try { const { net } = require('electron'); if (net && net.fetch) return net.fetch.bind(net); } catch { }   // respects the PC's proxy settings
  return fetch;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256'); const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d)); s.on('error', reject); s.on('end', () => resolve(h.digest('hex')));
  });
}

// Downloads url -> dest with resume. onBytes(n) is called for every chunk received.
async function downloadOne(item, dest, { signal, onBytes, fetchImpl, tries = 6 } = {}) {
  const part = dest + '.part'; fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) {
    const st = fs.statSync(dest);
    if (st.size === item.size && (!item.sha256 || item.verified || (await sha256File(dest)) === item.sha256)) { onBytes && onBytes(item.size, true); return dest; }
    fs.rmSync(dest, { force: true });
  }
  const f = fetchImpl || getFetch();
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (signal && signal.aborted) throw new EngineError('Download paused. Press Try again to carry on.');
    let have = 0; try { have = fs.statSync(part).size; } catch { }
    if (item.size && have > item.size) { fs.rmSync(part, { force: true }); have = 0; }
    if (item.size && have === item.size) break;
    onBytes && onBytes(have, true);   // tell the progress bar what is already on disk
    try {
      const headers = { 'User-Agent': 'MusicPilot-AI' }; if (have) headers.Range = `bytes=${have}-`;
      const res = await f(item.url, { headers, redirect: 'follow', signal });
      if (res.status === 416) { fs.rmSync(part, { force: true }); throw new Error('range not satisfiable'); }
      if (!res.ok) { const e = new Error(`server said ${res.status}`); e.status = res.status; throw e; }
      let append = have > 0 && res.status === 206;
      if (!append && have) { have = 0; onBytes && onBytes(0, true); }
      const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
      const done = new Promise((ok, bad) => { out.on('finish', ok); out.on('error', bad); });
      const reader = res.body.getReader(); let got = have;
      try {
        for (; ;) {
          const { done: end, value } = await reader.read(); if (end) break;
          got += value.length; if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
          onBytes && onBytes(got, false);
        }
      } finally { out.end(); await done.catch(() => { }); }
      if (item.size && got !== item.size) throw new Error(`incomplete download (${got} of ${item.size} bytes)`);
      break;
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw new EngineError('Download paused. Press Try again to carry on.');
      if (e.status === 401 || e.status === 403) throw new EngineError(`The download server refused the connection (error ${e.status}). If you use a VPN, firewall or a web filter in your antivirus, let MusicPilot reach huggingface.co, download.pytorch.org, files.pythonhosted.org and github.com, then press Try again.`, item.url);
      if (e.status && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) throw new EngineError(`A file the song engine needs is no longer available (${path.basename(dest)}, error ${e.status}). An update to MusicPilot will fix this.`, item.url);
      if (attempt === tries) throw e;
      await sleep(Math.min(30000, 1500 * 2 ** attempt));
    }
  }
  if (item.sha256) {
    const got = await sha256File(part);
    if (got !== item.sha256) { fs.rmSync(part, { force: true }); throw new EngineError(`A downloaded file was damaged on the way (${path.basename(dest)}). Press Try again to fetch it again.`, `sha256 ${got} != ${item.sha256}`); }
  }
  fs.renameSync(part, dest);
  return dest;
}

function runProc(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    let out = '', err = '';
    p.stdout && p.stdout.on('data', (d) => { out += d; if (out.length > 4e5) out = out.slice(-2e5); opts.onLine && String(d).split(/\r?\n/).forEach((l) => l && opts.onLine(l)); });
    p.stderr && p.stderr.on('data', (d) => { err += d; if (err.length > 4e5) err = err.slice(-2e5); });
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve({ out, err }) : reject(new EngineError(opts.fail || 'Setting up the song engine went wrong.', (err || out).split('\n').filter(Boolean).slice(-30).join('\n'))));
  });
}

function createInstaller({ root, platform = process.platform, manifest = null, fetchImpl = null, appEngineDir = path.join(__dirname, '..', '..', 'engine') } = {}) {
  const M = manifest || manifestFor(platform);
  const win = platform === 'win32';
  const P = {
    root, dl: path.join(root, 'downloads'), python: path.join(root, 'python'), ace: path.join(root, 'acestep'), ckpt: path.join(root, 'checkpoints'),
    runner: path.join(root, 'runner'), state: path.join(root, 'state.json'),
  };
  const pyExe = () => win ? path.join(P.python, 'python.exe') : path.join(P.python, 'bin', 'python3');
  const readState = () => { try { return JSON.parse(fs.readFileSync(P.state, 'utf8')); } catch { return {}; } };
  const writeState = (s) => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(P.state + '.tmp', JSON.stringify(s, null, 1)); fs.renameSync(P.state + '.tmp', P.state); };
  const wheelsKey = () => crypto.createHash('sha256').update(M.wheels.map((w) => w.sha256).join(',')).digest('hex').slice(0, 16);

  function componentInstalled(st, cid) {
    const c = M.models[cid]; if (!c) return false;
    if (!st.models || st.models[cid] !== c.revision) return false;
    // ACE-Step re-syncs the small model-code .py files in the checkpoint folders itself, so only their presence is checked
    return c.files.every((f) => { try { const sz = fs.statSync(path.join(P.ckpt, c.dir, f.path)).size; return /\.py$/.test(f.path) || sz === f.size; } catch { return false; } });
  }
  function runtimeInstalled(st = readState()) {
    return st.layout === ENGINE_LAYOUT && st.python === M.python.sha256 && st.wheels === wheelsKey() && st.acestep === M.acestep.commit && fs.existsSync(pyExe())
      && fs.existsSync(path.join(P.ace, 'acestep', 'inference.py'));
  }
  // What still needs downloading for these components (sizes in bytes)
  function needs(components) {
    const st = readState(); const items = [];
    if (!runtimeInstalled(st)) {
      items.push({ kind: 'python', label: 'Python 3.11 (private copy for MusicPilot)', ...M.python, dest: path.join(P.dl, M.python.name) });
      for (const w of M.wheels) items.push({ kind: 'wheel', label: w.package, ...w, dest: path.join(P.dl, 'wheels', decodeURIComponent(w.name)) });
      items.push({ kind: 'acestep', label: 'ACE-Step 1.5 code', ...M.acestep, dest: path.join(P.dl, `acestep-${M.acestep.commit}.zip`) });
    }
    for (const cid of components) {
      if (componentInstalled(st, cid)) continue;
      const c = M.models[cid]; if (!c) throw new EngineError(`Unknown engine part ${cid}`);
      for (const f of c.files) items.push({ kind: 'model', component: cid, label: c.label, ...f, dest: path.join(P.ckpt, c.dir, f.path) });
    }
    return items;
  }
  function sizes(components) {
    const items = needs(components); const by = {};
    for (const it of items) { const k = it.kind === 'model' ? it.component : it.kind === 'wheel' ? 'python-packages' : it.kind; by[k] = (by[k] || 0) + it.size; }
    const download = items.reduce((a, i) => a + i.size, 0);
    // room needed: the downloads, plus unpacked Python packages (about 1.6x the wheels, wheels are deleted afterwards)
    const wheelBytes = items.filter((i) => i.kind === 'wheel').reduce((a, i) => a + i.size, 0);
    return { download, byPart: by, diskNeeded: download + wheelBytes * 1.6 + 5e8, files: items.length };
  }
  function freeBytes() {
    try { fs.mkdirSync(root, { recursive: true }); const s = fs.statfsSync(root); return s.bavail * s.bsize; } catch { return null; }
  }

  let current = null;
  async function install(components, onProgress = () => { }) {
    if (current) return current;
    const ac = new AbortController();
    current = (async () => {
      const items = needs(components);
      const sz = sizes(components);
      const free = freeBytes();
      if (free != null && free < sz.diskNeeded) throw new EngineError(`Not enough free space on your drive: the song engine needs ${(sz.diskNeeded / 1e9).toFixed(1)} GB and there is ${(free / 1e9).toFixed(1)} GB free. Free up some space and press Try again.`);
      const total = items.reduce((a, i) => a + i.size, 0);
      const have = new Map(); let lastEmit = 0; const t0 = Date.now(); let startBytes = null;
      const sum = () => { let s = 0; for (const v of have.values()) s += v; return s; };
      const emit = (force, label) => {
        const now = Date.now(); if (!force && now - lastEmit < 250) return; lastEmit = now;
        const done = sum(); if (startBytes == null) startBytes = done;
        const secs = (now - t0) / 1000; const speed = secs > 2 ? (done - startBytes) / secs : 0;
        onProgress({ phase: 'download', label, done, total, speed, eta: speed > 0 ? (total - done) / speed : null, filesDone: [...have.entries()].filter(([k, v]) => v >= (items[k] ? items[k].size : 0)).length, files: items.length });
      };
      // biggest first, 3 at a time (Hugging Face and PyTorch's servers are fast; this keeps a slow file from holding up the rest)
      const order = items.map((it, i) => i).sort((a, b) => items[b].size - items[a].size);
      let next = 0;
      const worker = async () => {
        while (next < order.length) {
          const i = order[next++]; const it = items[i];
          await downloadOne(it, it.dest, { signal: ac.signal, fetchImpl, onBytes: (n) => { have.set(i, n); emit(false, it.label); } });
          have.set(i, it.size); emit(true, it.label);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      emit(true, 'Downloaded');

      const st = readState();
      if (!runtimeInstalled(st)) {
        onProgress({ phase: 'unpack', label: 'Unpacking Python', done: 0, total: 1 });
        fs.rmSync(P.python, { recursive: true, force: true });
        const tarball = items.find((i) => i.kind === 'python').dest;
        await runProc(win ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', tarball, '-C', root], { fail: 'Could not unpack Python.' });
        if (!fs.existsSync(pyExe())) throw new EngineError('Could not unpack Python.', 'python executable missing after extract');
        onProgress({ phase: 'install', label: 'Installing the AI engine (PyTorch and friends): a few minutes', done: 0, total: 1 });
        const wheelFiles = items.filter((i) => i.kind === 'wheel').map((i) => i.dest);
        await runProc(pyExe(), ['-m', 'pip', 'install', '--no-index', '--no-deps', '--no-warn-script-location', '--disable-pip-version-check', '--no-cache-dir', ...wheelFiles],
          { fail: 'Installing the AI engine went wrong.', env: { ...process.env, PYTHONNOUSERSITE: '1', PIP_NO_INPUT: '1' } });
        onProgress({ phase: 'unpack', label: 'Unpacking ACE-Step', done: 0, total: 1 });
        const tmp = path.join(root, 'acestep.new'); fs.rmSync(tmp, { recursive: true, force: true });
        const zip = items.find((i) => i.kind === 'acestep').dest;
        await runProc(pyExe(), ['-I', '-m', 'zipfile', '-e', zip, tmp], { fail: 'Could not unpack ACE-Step.' });
        fs.rmSync(P.ace, { recursive: true, force: true }); fs.renameSync(path.join(tmp, M.acestep.top), P.ace); fs.rmSync(tmp, { recursive: true, force: true });
        onProgress({ phase: 'check', label: 'Checking the engine starts', done: 0, total: 1 });
        await runProc(pyExe(), ['-s', '-c', CHECK_SCRIPT], { fail: 'The AI engine was installed but will not start.', env: engineEnv() });
        const s2 = readState(); Object.assign(s2, { layout: ENGINE_LAYOUT, python: M.python.sha256, wheels: wheelsKey(), acestep: M.acestep.commit, installed: new Date().toISOString() }); writeState(s2);
        // the downloaded package files are no longer needed (saves about 4 GB)
        fs.rmSync(path.join(P.dl, 'wheels'), { recursive: true, force: true }); fs.rmSync(tarball, { force: true }); fs.rmSync(zip, { force: true });
      }
      const s3 = readState(); s3.models = s3.models || {};
      for (const cid of components) if (M.models[cid]) s3.models[cid] = M.models[cid].revision;
      writeState(s3);
      for (const cid of components) if (!componentInstalled(s3, cid)) throw new EngineError('Some model files are missing after the download. Press Try again.', cid);
      syncRunner();
      onProgress({ phase: 'done', label: 'Ready', done: 1, total: 1 });
      return true;
    })();
    current.abort = () => ac.abort();
    try { return await current; } catch (e) { throw plainError(e); } finally { current = null; }
  }
  function cancel() { if (current && current.abort) current.abort(); }
  // copy the runner script out of the app package (Python can't read inside app.asar)
  function syncRunner() {
    fs.mkdirSync(P.runner, { recursive: true });
    for (const f of ['runner.py']) {
      const src = fs.readFileSync(path.join(appEngineDir, f));
      const dst = path.join(P.runner, f);
      try { if (Buffer.compare(fs.readFileSync(dst), src) === 0) continue; } catch { }
      fs.writeFileSync(dst, src);
    }
    return path.join(P.runner, 'runner.py');
  }
  function engineEnv() {
    return {
      ...process.env, PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONPATH: P.ace,
      ACESTEP_CHECKPOINTS_DIR: P.ckpt, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
      TOKENIZERS_PARALLELISM: 'false', ACESTEP_INIT_LLM: 'false', PYTORCH_CUDA_ALLOC_CONF: 'expandable_segments:True',
    };
  }
  function status(components) {
    const st = readState();
    return {
      runtime: runtimeInstalled(st), components: Object.fromEntries((components || Object.keys(M.models)).map((c) => [c, componentInstalled(st, c)])),
      sizes: sizes(components || []), free: freeBytes(), installing: !!current, state: st,
    };
  }
  return { paths: P, manifest: M, pyExe, needs, sizes, install, cancel, status, readState, writeState, runtimeInstalled, componentInstalled: (c) => componentInstalled(readState(), c), engineEnv, syncRunner };
}

module.exports = { createInstaller, downloadOne, plainError, EngineError, manifestFor, ENGINE_LAYOUT };
