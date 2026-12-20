// End-to-end check of "Make a song" on a machine with NO graphics card (GitHub's cloud PCs):
//   1. the app's own installer downloads and sets up everything from the pinned manifest (Python, PyTorch, ACE-Step, models)
//   2. makes a short song on the processor from test lyrics + a style, then "another version" (new seed)
//   3. checks the files: tags, lyrics kept exactly, sidecar with style/seed/settings, real audio (not silence)
//   4. runs the take through the Song Doctor check and one-click fix (original must not change)
// Run:  node test/songmaker-engine.e2e.js        (env: MP_ENGINE_ROOT, MP_TEST_SUMMARY, MP_TAKE_SECONDS)
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('node:assert/strict');
const media = require('../services/media');
const doctor = require('../services/doctor');
const { createSongMaker, TAG_LINE } = require('../services/songmaker');

const ROOT = process.env.MP_ENGINE_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), 'mp-engine-'));
const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-lib-'));
fs.mkdirSync(path.join(LIB, 'data'), { recursive: true }); fs.writeFileSync(path.join(LIB, 'data', 'report.json'), '[]');
const SECS = +(process.env.MP_TAKE_SECONDS || 12);
const OUT = process.env.MP_TEST_SUMMARY || path.join(os.tmpdir(), 'mp-engine-summary');
fs.mkdirSync(OUT, { recursive: true });
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const LYRICS = '[Verse]\nDriving down a dusty road tonight\nSinging every word I know by heart\n[Chorus]\nOh oh, take me home';
const summary = { started: new Date().toISOString(), platform: process.platform, steps: [] };
const step = (name, extra = {}) => { const s = { name, at: new Date().toISOString(), ...extra }; summary.steps.push(s); console.log('==>', name, JSON.stringify(extra)); fs.writeFileSync(path.join(OUT, 'engine-summary.json'), JSON.stringify(summary, null, 1)); };

(async () => {
  const events = [];
  let waitTake = null;
  const maker = createSongMaker({
    userData: ROOT, getRoot: () => LIB, media, log: (...a) => console.log('[log]', ...a),
    onEvent: (e) => {
      if (e.type === 'install') { if (e.phase !== 'download' || Math.random() < 0.01) console.log('[install]', e.phase, e.label || '', e.done && e.total ? (100 * e.done / e.total).toFixed(1) + '%' : '', e.speed ? (e.speed / 1e6).toFixed(1) + ' MB/s' : ''); return; }
      if (e.type === 'generate') { if (Math.random() < 0.2) console.log('[gen]', e.stage, (e.p || 0).toFixed(2), e.message || ''); return; }
      events.push(e); console.log('[event]', JSON.stringify(e).slice(0, 600));
      if (waitTake && (e.type === 'take' || e.type === 'failed')) waitTake(e);
    },
  });
  const st0 = await maker.status();
  step('plan', { ideal: st0.ideal.summary, tier: st0.ideal.tier, download: st0.download });
  assert.equal(st0.ideal.device, 'cpu', 'cloud test machines have no graphics card');

  const t0 = Date.now();
  await maker.install();
  const st1 = await maker.status();
  step('installed', { seconds: Math.round((Date.now() - t0) / 1000), ready: st1.ready, usable: st1.usable && st1.usable.summary });
  assert.ok(st1.ready, 'engine should be ready after install');
  // a second install call must be a no-op (everything already there)
  const again = maker._inst.sizes(st1.ideal.components); assert.equal(again.download, 0, 'nothing more to download');

  const take = (fn) => new Promise((resolve) => { waitTake = resolve; fn(); });
  const t1 = Date.now();
  const e1 = await take(() => maker.generate({ title: 'CI Test Song', style: 'upbeat country, male vocals, acoustic guitar', lyrics: LYRICS, duration: SECS }));
  step('take 1', { seconds: Math.round((Date.now() - t1) / 1000), event: e1 });
  assert.equal(e1.type, 'take', e1.message + '\n' + (e1.detail || ''));
  const f1 = e1.file; assert.ok(fs.existsSync(f1));
  const side1 = JSON.parse(fs.readFileSync(f1.replace(/\.flac$/, '.json'), 'utf8'));
  const tags = await media.tags(f1);
  assert.equal(tags.title, 'CI Test Song (take 1)'); assert.equal(tags.artist, 'wilbous'); assert.ok(tags.comment.includes(TAG_LINE));
  assert.equal(tags.lyrics.trim(), LYRICS, 'lyrics must be exactly what was given');
  assert.equal(side1.lyrics, LYRICS); assert.equal(side1.style, 'upbeat country, male vocals, acoustic guitar'); assert.ok(Number.isInteger(side1.seed));
  assert.equal(side1.settings.device, 'cpu');
  const L = await media.loudness(f1);
  step('take 1 measured', { lufs: +L.input_i, tp: +L.input_tp, duration: L.duration, sidecar: side1.settings, timing: side1.timing });
  assert.ok(Math.abs(L.duration - SECS) < 1.5, 'length ' + L.duration);
  assert.ok(+L.input_i > -45, 'take should not be silent: ' + L.input_i);

  const t2 = Date.now();
  const e2 = await take(() => maker.anotherVersion(f1.replace(/\.flac$/, '.json')));
  step('take 2 (another version)', { seconds: Math.round((Date.now() - t2) / 1000), event: e2 });
  assert.equal(e2.type, 'take', e2.message + '\n' + (e2.detail || ''));
  const side2 = JSON.parse(fs.readFileSync(e2.file.replace(/\.flac$/, '.json'), 'utf8'));
  assert.equal(side2.take, 2); assert.notEqual(side2.seed, side1.seed); assert.ok(fs.existsSync(f1), 'take 1 must be kept');
  assert.notEqual(sha(f1), sha(e2.file));

  const before = sha(f1);
  const c = await doctor.check(f1, { artist: 'wilbous' });
  step('song doctor check', { issues: c.issues.map((i) => i.id), loudness: c.loudness });
  const r = await doctor.fix(f1, { outDir: path.join(path.dirname(f1), 'MusicPilot fixed'), artist: 'wilbous', title: 'CI Test Song (take 1)' });
  step('song doctor fix', { ok: r.ok, skipped: !!r.skipped, lines: r.lines, files: r.files, after: r.after && r.after.loudness });
  assert.ok(r.ok, 'Song Doctor should fix the take: ' + JSON.stringify(r.worse || r.lines));
  assert.equal(sha(f1), before, 'original take must not change');
  for (const f of [f1, e2.file, f1.replace(/\.flac$/, '.json'), r.files && r.files.wav, r.files && r.files.mp3].filter(Boolean)) fs.copyFileSync(f, path.join(OUT, path.basename(f)));
  maker.stop();
  summary.ok = true; step('all good');
  setTimeout(() => process.exit(0), 1500);
})().catch((e) => { console.error(e); if (e.detail) console.error('DETAIL:\n' + e.detail); summary.ok = false; summary.error = String(e.stack || e); try { fs.writeFileSync(path.join(OUT, 'engine-summary.json'), JSON.stringify(summary, null, 1)); } catch { } process.exit(1); });
