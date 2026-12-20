// Song maker unit tests: GPU tier choice (made-up cards: 4, 6, 8, 12 and 24 GB, plus no card / old card / his 1660 Ti),
// and the download manager (resume after a dropped connection, checksum, plain-English errors) against a local test server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const gpu = require('../services/songmaker/gpu');
const { downloadOne, createInstaller, plainError } = require('../services/songmaker/installer');
const { autoDuration, safeName } = require('../services/songmaker');

const card = (name, gb, compute = 8.6) => ({ gpus: [{ vendor: 'nvidia', name, vramGB: gb, compute }], ramGB: 16 });

test('4 GB card → tier1: 2B turbo, no song planner, INT8, everything parked in RAM', () => {
  const p = gpu.choosePlan(card('NVIDIA GeForce GTX 1650', 4, 7.5));
  assert.equal(p.tier, 'tier1'); assert.equal(p.device, 'cuda'); assert.equal(p.dit, 'acestep-v15-turbo'); assert.equal(p.lm, null);
  assert.equal(p.quantization, 'int8_weight_only'); assert.equal(p.offloadToCpu, true); assert.equal(p.offloadDitToCpu, true);
  assert.deepEqual(p.components, ['vae', 'text-encoder', 'dit-turbo']);
});

test('6 GB card (his GTX 1660 Ti, 6144 MiB) → tier2: 2B turbo, no LM, INT8, full CPU offload, float32 from the start (float16 gives NaN on GTX 16)', () => {
  const hw = { gpus: gpu.parseNvidiaSmi('NVIDIA GeForce GTX 1660 Ti, 6144, 7.5, 566.36'), ramGB: 16 };
  assert.equal(hw.gpus[0].vramGB, 6); assert.equal(hw.gpus[0].compute, 7.5);
  const p = gpu.choosePlan(hw);
  assert.equal(p.tier, 'tier2'); assert.equal(p.lm, null); assert.equal(p.quantization, 'int8_weight_only');
  assert.equal(p.offloadToCpu, true); assert.equal(p.offloadDitToCpu, true); assert.equal(p.checkEachTake, true); assert.equal(p.precision, 'fp32');
  assert.ok(gpu.isGtx16(hw.gpus[0].name));
  // after a bad float16 take on this card, MusicPilot remembers and goes straight to float32
  assert.equal(gpu.choosePlan(hw, { fp32Gpus: ['NVIDIA GeForce GTX 1660 Ti'] }).precision, 'fp32');
});

test('8 GB card → tier3: 2B turbo + 0.6B song planner, INT8, CPU offload', () => {
  const p = gpu.choosePlan(card('NVIDIA GeForce RTX 3060 Ti', 8));
  assert.equal(p.tier, 'tier3'); assert.equal(p.lm, 'acestep-5Hz-lm-0.6B'); assert.equal(p.quantization, 'int8_weight_only');
  assert.deepEqual(p.components, ['vae', 'text-encoder', 'dit-turbo', 'lm-0.6B']);
});

test('12 GB card → tier4: 2B turbo + 0.6B planner', () => {
  const p = gpu.choosePlan(card('NVIDIA GeForce RTX 3060', 12));
  assert.equal(p.tier, 'tier4'); assert.equal(p.dit, 'acestep-v15-turbo'); assert.equal(p.lm, 'acestep-5Hz-lm-0.6B');
});

test('16 GB card → tier6a: XL (4B) turbo + 1.7B planner, INT8 with offload', () => {
  const p = gpu.choosePlan(card('NVIDIA GeForce RTX 4070 Ti SUPER', 15.99));
  assert.equal(p.tier, 'tier6a'); assert.equal(p.dit, 'acestep-v15-xl-turbo'); assert.equal(p.lm, 'acestep-5Hz-lm-1.7B'); assert.equal(p.quantization, 'int8_weight_only');
});

test('24 GB card → tier6b: XL turbo + 1.7B planner, full precision, no offload', () => {
  const p = gpu.choosePlan(card('NVIDIA GeForce RTX 4090', 23.99));
  assert.equal(p.tier, 'tier6b'); assert.equal(p.dit, 'acestep-v15-xl-turbo'); assert.equal(p.quantization, null); assert.equal(p.offloadToCpu, false);
  assert.deepEqual(p.components, ['vae', 'text-encoder', 'dit-xl-turbo', 'lm-1.7B']);
  assert.equal(gpu.choosePlan(card('NVIDIA RTX 6000 Ada', 48)).lm, 'acestep-5Hz-lm-4B');
});

test('no NVIDIA card, too-old card, or tiny card → processor mode (INT8 so it fits in 16 GB RAM)', () => {
  for (const hw of [{ gpus: [], ramGB: 16 }, card('NVIDIA GeForce GTX 1080', 8, 6.1), card('NVIDIA GeForce GT 1030', 2, 6.1)]) {
    const p = gpu.choosePlan(hw);
    assert.equal(p.device, 'cpu'); assert.equal(p.tier, 'cpu'); assert.equal(p.lm, null); assert.equal(p.quantization, 'int8_weight_only');
  }
  assert.equal(gpu.choosePlan({ gpus: [], ramGB: 64 }).quantization, null);
});

test('GPU upgrade: bigger plan falls back to the models already downloaded while the new ones arrive', () => {
  const p = gpu.choosePlan(card('NVIDIA GeForce RTX 5080', 15.99));
  const f = gpu.fallbacks(p);
  assert.equal(f[0].tier, 'tier6a');
  assert.ok(f.some((x) => x.dit === 'acestep-v15-turbo' && !x.lm), 'should be able to keep using the 2B turbo model');
});

test('nvidia-smi parsing: several cards, old driver without compute_cap, junk', () => {
  const g = gpu.parseNvidiaSmi('NVIDIA GeForce RTX 3090, 24576, 8.6, 560.1\r\nNVIDIA GeForce GTX 1660 Ti, 6144\r\n\r\nNo devices were found');
  assert.equal(g.length, 2); assert.equal(g[0].vramGB, 24); assert.equal(g[1].compute, null);
  assert.equal(gpu.choosePlan({ gpus: g, ramGB: 32 }).tier, 'tier6b');   // picks the biggest card
});

test('song length from lyrics, and safe file names', () => {
  assert.equal(autoDuration(''), 120);
  const lyr = '[Verse 1]\n' + 'line\n'.repeat(8) + '[Chorus]\n' + 'hook\n'.repeat(4) + '[Verse 2]\n' + 'line\n'.repeat(8) + '[Chorus]\n' + 'hook\n'.repeat(4);
  const d = autoDuration(lyr); assert.ok(d >= 120 && d <= 150, String(d));
  assert.equal(autoDuration('x\n'.repeat(500), 240), 240);
  assert.equal(safeName('My: "Song"?/2'), 'My Song2');
});

// ---------------- downloads ----------------
function server(payload, { dropAt = null, noRange = false } = {}) {
  let hits = 0;
  const s = http.createServer((req, res) => {
    hits++;
    const range = !noRange && req.headers.range && /bytes=(\d+)-/.exec(req.headers.range);
    const start = range ? +range[1] : 0;
    res.writeHead(range ? 206 : 200, { 'Content-Length': payload.length - start, ...(range ? { 'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}` } : {}) });
    const body = payload.subarray(start);
    if (dropAt && hits === 1) { res.write(body.subarray(0, dropAt)); setTimeout(() => res.destroy(), 30); return; }
    res.end(body);
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r({ s, url: `http://127.0.0.1:${s.address().port}/f.bin`, hits: () => hits })));
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mp-dl-'));

test('download resumes after the connection drops half way (HTTP Range), and checks SHA-256', async () => {
  const data = crypto.randomBytes(3 * 1024 * 1024); const sha = crypto.createHash('sha256').update(data).digest('hex');
  const { s, url, hits } = await server(data, { dropAt: 1024 * 1024 });
  const dest = path.join(tmp(), 'f.bin'); const seen = [];
  try {
    await downloadOne({ url, size: data.length, sha256: sha }, dest, { onBytes: (n) => seen.push(n), tries: 4 });
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex'), sha);
    assert.ok(hits() >= 2, 'should have reconnected');
    assert.ok(seen.some((n) => n >= 1024 * 1024 && n < data.length), 'progress should continue from the bytes already on disk');
    assert.ok(!fs.existsSync(dest + '.part'));
  } finally { s.close(); }
});

test('a damaged download is thrown away with a plain-English message', async () => {
  const data = crypto.randomBytes(200000);
  const { s, url } = await server(data);
  const dest = path.join(tmp(), 'f.bin');
  try {
    await assert.rejects(downloadOne({ url, size: data.length, sha256: '0'.repeat(64) }, dest, { tries: 1 }), /damaged on the way/);
    assert.ok(!fs.existsSync(dest) && !fs.existsSync(dest + '.part'));
  } finally { s.close(); }
});

test('server that ignores Range: starts the file again instead of corrupting it', async () => {
  const data = crypto.randomBytes(500000); const sha = crypto.createHash('sha256').update(data).digest('hex');
  const { s, url } = await server(data, { noRange: true });
  const dest = path.join(tmp(), 'f.bin'); fs.writeFileSync(dest + '.part', data.subarray(0, 1000));
  try { await downloadOne({ url, size: data.length, sha256: sha }, dest); assert.equal(fs.readFileSync(dest).length, data.length); } finally { s.close(); }
});

test('errors are explained in plain English', () => {
  assert.match(plainError(Object.assign(new Error('x'), { code: 'ENOSPC' })).plain, /drive is full/);
  assert.match(plainError(new Error('fetch failed')).plain, /internet connection/);
  assert.match(plainError(Object.assign(new Error('x'), { code: 'EPERM' })).plain, /would not let MusicPilot/);
});

test('installer works out sizes per part and what is already there', () => {
  const root = tmp();
  const manifest = {
    python: { name: 'py.tar.gz', url: 'http://x/py', size: 30, sha256: 'a' }, acestep: { commit: 'c', url: 'http://x/z', size: 9, sha256: 'b', top: 't' },
    wheels: [{ name: 'torch.whl', package: 'torch', url: 'http://x/t', size: 3000, sha256: 'c' }],
    models: { vae: { label: 'VAE', revision: 'r1', dir: 'vae', size: 100, files: [{ path: 'm.safetensors', size: 100, url: 'http://x/m', sha256: 'd' }] },
      'dit-turbo': { label: 'DiT', revision: 'r1', dir: 'acestep-v15-turbo', size: 400, files: [{ path: 'model.safetensors', size: 400, url: 'http://x/d', sha256: 'e' }] } },
  };
  const ins = createInstaller({ root, platform: 'linux', manifest });
  const s = ins.sizes(['vae', 'dit-turbo']);
  assert.equal(s.download, 30 + 9 + 3000 + 100 + 400); assert.equal(s.byPart['python-packages'], 3000); assert.equal(s.byPart['dit-turbo'], 400);
  // pretend the VAE is installed: it drops out of the list
  fs.mkdirSync(path.join(root, 'checkpoints', 'vae'), { recursive: true }); fs.writeFileSync(path.join(root, 'checkpoints', 'vae', 'm.safetensors'), Buffer.alloc(100));
  ins.writeState({ models: { vae: 'r1' } });
  assert.equal(ins.sizes(['vae', 'dit-turbo']).byPart.vae, undefined);
  assert.equal(ins.componentInstalled('vae'), true); assert.equal(ins.componentInstalled('dit-turbo'), false);
  // ACE-Step rewrites the small model-code .py files itself: that must not make MusicPilot think the model is missing
  manifest.models.vae.files.push({ path: 'modeling.py', size: 10, url: 'http://x/py', sha256: null });
  fs.writeFileSync(path.join(root, 'checkpoints', 'vae', 'modeling.py'), 'a different, re-synced file');
  assert.equal(ins.componentInstalled('vae'), true);
});

test('the real manifests are complete and pinned (sizes, checksums, MIT weights)', () => {
  for (const f of ['manifest-win.json', 'manifest-linux.json']) {
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'));
    assert.ok(m.python.sha256 && m.python.size > 1e7);
    assert.ok(m.wheels.length > 20 && m.wheels.every((w) => /^[0-9a-f]{64}$/.test(w.sha256) && w.size > 0));
    assert.ok(m.wheels.some((w) => w.package === 'torch'));
    for (const c of ['vae', 'text-encoder', 'dit-turbo', 'lm-0.6B', 'lm-1.7B', 'lm-4B', 'dit-xl-turbo']) {
      assert.ok(m.models[c], c); assert.equal(m.models[c].licence, 'mit', c);
      assert.ok(m.models[c].files.every((x) => x.size > 0 && x.url.includes(m.models[c].revision)));
      assert.ok(m.models[c].files.filter((x) => /safetensors$/.test(x.path)).every((x) => /^[0-9a-f]{64}$/.test(x.sha256)), c + ' weights must be checksummed');
    }
    assert.ok(!m.wheels.find((w) => w.package === 'soundfile').name.endsWith('none-any.whl'), 'soundfile must be the wheel that includes libsndfile');
    if (f === 'manifest-win.json') assert.ok(m.wheels.find((w) => w.package === 'torch').name.includes('cu128') && m.wheels.every((w) => /win_amd64|none-any/.test(w.name)));
  }
});
