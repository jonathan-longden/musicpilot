// Suno page tests: the download catcher (simulated "will-download"), the Suno inbox watcher (file appears, grows,
// settles; picked up once; sidecar .txt/.json used; non-audio ignored) and a test WAV dropped in the inbox going through
// the real import: measuring, Song Doctor fix (fixed copies only) with the original left untouched.
// Run with:  npm test      (needs ffmpeg on PATH, or MP_FFMPEG=path\to\ffmpeg.exe)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');
const media = require('../services/media');
const { createCatcher, cleanFileName, classifyUrl, plainUserAgent, kindOf } = require('../services/suno/catcher');
const { createInboxWatcher, fromText, fromJson } = require('../services/suno/inbox');
const { createDownloadsCatcher } = require('../services/suno/downloads');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-suno-'));
const ff = (...args) => { const r = spawnSync(media.ffmpegPath(), ['-hide_banner', '-nostdin', '-v', 'error', '-y', ...args]); if (r.status !== 0) throw new Error(String(r.stderr)); };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const freshDir = (name) => { const d = path.join(TMP, name); fs.mkdirSync(d, { recursive: true }); return d; };

// a pretend Electron DownloadItem: the catcher calls setSavePath, then we "download" the bytes and emit done
class FakeItem extends EventEmitter {
  constructor(name, mime, bytes) { super(); this.name = name; this.mime = mime; this.bytes = bytes; this.savePath = null; }
  getFilename() { return this.name; } getMimeType() { return this.mime; } getURL() { return 'https://cdn1.suno.ai/x'; }
  setSavePath(p) { this.savePath = p; }
  async finish(state = 'completed', chunks = 3) {
    const part = Math.ceil(this.bytes.length / chunks);
    for (let i = 0; i < chunks; i++) { fs.appendFileSync(this.savePath, this.bytes.subarray(i * part, (i + 1) * part)); await new Promise((r) => setTimeout(r, 5)); }
    this.emit('done', {}, state);
  }
}

test('file names: clean, Windows-safe, Suno ids removed, extension from the file type', () => {
  assert.equal(cleanFileName('Neon Rain.wav'), 'Neon Rain.wav');
  assert.equal(cleanFileName('Neon_Rain_ 3f2a9c1e-1b2c-4d5e-8f90-1234567890ab.WAV'), 'Neon Rain.wav');
  assert.equal(cleanFileName('What? Is: "This" <song>|*.mp3'), 'What Is This song.mp3');
  assert.equal(cleanFileName('Midnight Drive', 'audio/mpeg'), 'Midnight Drive.mp3');
  assert.equal(cleanFileName('cover.jpeg'), 'cover.jpg');
  assert.equal(cleanFileName('...', 'audio/wav'), 'Suno song.wav');
  assert.equal(cleanFileName('CON.mp3'), 'CON song.mp3');
  assert.equal(cleanFileName('Song v1.2', 'audio/wav'), 'Song v1.2.wav');
  assert.equal(cleanFileName('..\\..\\evil/../Song.mp3'), 'Song.mp3');
  assert.equal(kindOf('x.mp4'), 'video'); assert.equal(kindOf('x', 'image/png'), 'image'); assert.equal(kindOf('x.wav'), 'audio'); assert.equal(kindOf('x.pdf'), 'other');
});

test('links: Suno stays inside, sign-in providers open as pop-ups, everything else goes to the normal browser', () => {
  assert.equal(classifyUrl('https://suno.com/create'), 'suno');
  assert.equal(classifyUrl('https://clerk.suno.com/v1/client'), 'suno');
  assert.equal(classifyUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1'), 'auth');
  assert.equal(classifyUrl('https://appleid.apple.com/auth/authorize'), 'auth');
  assert.equal(classifyUrl('https://discord.com/oauth2/authorize'), 'auth');
  assert.equal(classifyUrl('https://www.youtube.com/watch?v=1'), 'external');
  assert.equal(classifyUrl('https://suno.com.evil.example/create'), 'external');
  assert.equal(classifyUrl('http://suno.com/create'), 'external');   // not https: not trusted as Suno
  assert.equal(classifyUrl('file:///C:/Windows/win.ini'), 'blocked');
  assert.equal(classifyUrl('javascript:alert(1)'), 'blocked');
  assert.equal(plainUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) musicpilot-ai/1.5.0 Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36'),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.191 Safari/537.36');
});

test('download catcher: saves into the Suno inbox without asking, clean name, never overwrites, toast message', async () => {
  const inbox = path.join(freshDir('catch'), 'Suno inbox');   // does not exist yet: created on first download
  const saved = [], failed = [], started = [];
  const ses = new EventEmitter();
  const c = createCatcher({ inboxDir: inbox, onSaved: (i) => saved.push(i), onFailed: (i) => failed.push(i), onStarted: (i) => started.push(i) });
  c.attach(ses);
  const a = new FakeItem('Neon_Rain_3f2a9c1e-1b2c-4d5e-8f90-1234567890ab.wav', 'audio/wav', Buffer.alloc(5000, 1));
  ses.emit('will-download', {}, a, null);   // exactly what Electron's session does
  assert.equal(a.savePath, path.join(inbox, 'Neon Rain.wav'));
  assert.ok(c.isPending(a.savePath));
  await a.finish();
  assert.ok(!c.isPending(a.savePath));
  assert.equal(saved.length, 1); assert.equal(saved[0].title, 'Neon Rain'); assert.equal(saved[0].kind, 'audio');
  assert.equal(fs.readFileSync(a.savePath).length, 5000);
  // same song again: a second copy, the first is never overwritten
  const b = new FakeItem('Neon Rain.wav', 'audio/wav', Buffer.alloc(10, 2)); ses.emit('will-download', {}, b, null);
  assert.equal(b.savePath, path.join(inbox, 'Neon Rain (2).wav')); await b.finish();
  assert.equal(fs.readFileSync(a.savePath).length, 5000);
  // two at once with the same name get different files
  const c1 = new FakeItem('Twin.mp3', 'audio/mpeg', Buffer.alloc(10)), c2 = new FakeItem('Twin.mp3', 'audio/mpeg', Buffer.alloc(10));
  ses.emit('will-download', {}, c1, null); ses.emit('will-download', {}, c2, null);
  assert.notEqual(c1.savePath, c2.savePath);
  await c1.finish(); await c2.finish('cancelled');
  assert.equal(failed.length, 1); assert.equal(failed[0].state, 'cancelled');
  // cover and video are caught too
  const img = new FakeItem('Neon Rain', 'image/jpeg', Buffer.alloc(10)); ses.emit('will-download', {}, img, null); await img.finish();
  assert.equal(path.basename(img.savePath), 'Neon Rain.jpg'); assert.equal(saved.at(-1).kind, 'image');
  assert.equal(started.length, 5);
});

test('sidecar text and JSON: lyrics, title and style are read; a prompt is never treated as lyrics', () => {
  assert.deepEqual(fromText('[Verse]\nLine one\nLine two\n'), { lyrics: '[Verse]\nLine one\nLine two' });
  assert.deepEqual(fromText('Title: Neon Rain\nStyle: synthwave, female vocals\n\nLyrics:\n[Verse]\nCity lights\n\n[Chorus]\nNeon rain'),
    { title: 'Neon Rain', style: 'synthwave, female vocals', lyrics: '[Verse]\nCity lights\n\n[Chorus]\nNeon rain' });
  assert.deepEqual(fromJson({ title: 'X', lyrics: 'a\r\nb', tags: 'pop', created_at: '2026-12-01T10:00:00Z', id: '3f2a9c1e-1b2c-4d5e-8f90-1234567890ab' }),
    { title: 'X', lyrics: 'a\nb', style: 'pop', created: '2026-12-01T10:00:00.000Z', id: '3f2a9c1e-1b2c-4d5e-8f90-1234567890ab' });
  const p = fromJson({ title: 'Y', prompt: 'a happy song about dogs' });
  assert.equal(p.lyrics, undefined); assert.equal(p.description, 'a happy song about dogs');
  assert.deepEqual(fromJson({ title: 'Z', make_instrumental: true }), { title: 'Z', instrumental: true, lyrics: '' });
});

test('inbox watcher: waits until the file stops growing, picks it up once (also after a restart), uses sidecars, ignores the rest', async () => {
  const dir = freshDir('watch'); const statePath = path.join(TMP, 'watch-state.json');
  let t = 1_000_000; const now = () => t; const got = [];
  const mk = () => createInboxWatcher({ dir, statePath, now, stableMs: 4000, groupGraceMs: 6000, minBytes: 100, onSong: (i) => { got.push(i); return { queued: true }; } });
  const w = mk();
  const f = path.join(dir, 'Midnight Drive.mp3');
  fs.writeFileSync(f, Buffer.alloc(500)); await w.scan();
  t += 3000; fs.appendFileSync(f, Buffer.alloc(500)); await w.scan();   // still growing
  t += 3000; fs.appendFileSync(f, Buffer.alloc(500)); await w.scan();
  t += 3000; await w.scan(); assert.equal(got.length, 0, 'not before it has been the same size for 4 s');
  fs.writeFileSync(path.join(dir, 'Midnight Drive.txt'), 'Title: Midnight Drive\nStyle: country rock\nLyrics:\n[Verse]\nHeadlights on the highway');
  fs.writeFileSync(path.join(dir, 'notes.pdf'), Buffer.alloc(5000));
  fs.writeFileSync(path.join(dir, 'cover art.png'), Buffer.alloc(5000));
  fs.writeFileSync(path.join(dir, 'Half done.wav.crdownload'), Buffer.alloc(5000));
  fs.writeFileSync(path.join(dir, 'Half done.wav.part'), Buffer.alloc(5000));
  t += 2000; await w.scan();
  assert.equal(got.length, 1, 'picked up once it settled');
  assert.equal(got[0].file, f); assert.equal(got[0].title, 'Midnight Drive'); assert.equal(got[0].style, 'country rock'); assert.equal(got[0].lyrics, '[Verse]\nHeadlights on the highway');
  for (let i = 0; i < 5; i++) { t += 5000; await w.scan(); }
  assert.equal(got.length, 1, 'only once; non-audio and part-downloaded files ignored');
  w.stop();
  const w2 = mk(); for (let i = 0; i < 4; i++) { t += 5000; await w2.scan(); }
  assert.equal(got.length, 1, 'not again after a restart'); assert.ok(w2.isDone(f));
  // the original is untouched
  assert.equal(fs.statSync(f).size, 1500);
});

test('inbox watcher: WAV and MP3 of the same song -> the WAV is imported, once; JSON sidecar; tiny and pending files wait', async () => {
  const dir = freshDir('pair'); let t = 5_000_000; const got = []; let pending = true; let accept = false;
  const w = createInboxWatcher({ dir, statePath: path.join(TMP, 'pair-state.json'), now: () => t, minBytes: 100, isPending: (f) => pending && /Pending/.test(f),
    onSong: (i) => { if (!accept) return false; got.push(i); return { queued: true }; } });
  fs.writeFileSync(path.join(dir, 'Neon Rain.mp3'), Buffer.alloc(1000)); await w.scan();
  t += 2000; fs.writeFileSync(path.join(dir, 'Neon Rain.wav'), Buffer.alloc(9000));
  fs.writeFileSync(path.join(dir, 'Neon Rain.json'), JSON.stringify({ title: 'Neon Rain', lyrics: 'City lights\nNeon rain', tags: 'synthwave' }));
  fs.writeFileSync(path.join(dir, 'Neon Rain.jpeg'), Buffer.alloc(100));
  fs.writeFileSync(path.join(dir, 'Pending Song.wav'), Buffer.alloc(9000));
  fs.writeFileSync(path.join(dir, 'tiny.wav'), Buffer.alloc(10));
  for (let i = 0; i < 3; i++) { t += 3000; await w.scan(); }
  assert.equal(got.length, 0, 'no library yet (onSong said no): nothing marked done');
  accept = true; t += 3000; await w.scan();
  assert.equal(got.length, 1); assert.equal(path.basename(got[0].file), 'Neon Rain.wav'); assert.deepEqual(got[0].others.map((o) => path.basename(o)), ['Neon Rain.mp3']);
  assert.equal(got[0].lyrics, 'City lights\nNeon rain'); assert.equal(got[0].style, 'synthwave'); assert.equal(path.basename(got[0].cover), 'Neon Rain.jpeg');
  t += 5000; await w.scan(); assert.equal(got.length, 1, 'the MP3 twin is not imported separately; the pending download waits');
  pending = false; t += 5000; await w.scan(); t += 5000; await w.scan();
  assert.equal(got.length, 2); assert.equal(path.basename(got[1].file), 'Pending Song.wav');
  t += 5000; await w.scan(); assert.equal(got.length, 2, 'tiny file ignored');
});

test('catcher + watcher together: a download is not picked up while it is still downloading', async () => {
  const dir = freshDir('together'); let t = 9_000_000; const got = [];
  const c = createCatcher({ inboxDir: dir });
  const w = createInboxWatcher({ dir, statePath: path.join(TMP, 'together.json'), now: () => t, minBytes: 100, isPending: (f) => c.isPending(f), onSong: (i) => { got.push(i); return {}; } });
  const ses = new EventEmitter(); c.attach(ses);
  const item = new FakeItem('Slow Song.wav', 'audio/wav', Buffer.alloc(3000)); ses.emit('will-download', {}, item, null);
  fs.writeFileSync(item.savePath, Buffer.alloc(1000));   // first part written, then the connection is slow
  for (let i = 0; i < 4; i++) { t += 5000; await w.scan(); }
  assert.equal(got.length, 0, 'still downloading');
  fs.rmSync(item.savePath); await item.finish('completed', 2);
  t += 1000; await w.scan(); t += 7000; await w.scan();
  assert.equal(got.length, 1); assert.equal(fs.statSync(got[0].file).size, 3000);
});

test('Suno in the browser: only songs downloaded after switching on are copied from Downloads to the inbox, once, originals untouched', async () => {
  const dl = freshDir('Downloads'); const inbox = path.join(freshDir('bm'), 'Suno inbox');
  const old = path.join(dl, 'Old Song.mp3'); fs.writeFileSync(old, Buffer.alloc(4000));
  const past = new Date(Date.now() - 3600e3); fs.utimesSync(old, past, past);
  await new Promise((r) => setTimeout(r, 2600)); const since = new Date().toISOString(); await new Promise((r) => setTimeout(r, 50));
  let t = Date.now(); const copied = [];
  const d = createDownloadsCatcher({ downloadsDir: dl, inboxDir: inbox, since, statePath: path.join(TMP, 'dl-state.json'), now: () => t, minBytes: 100, onCopied: (i) => copied.push(i) });
  const fresh = path.join(dl, 'Neon_Rain_3f2a9c1e-1b2c-4d5e-8f90-1234567890ab.mp3'); fs.writeFileSync(fresh, Buffer.alloc(6000));
  fs.writeFileSync(path.join(dl, 'Neon_Rain_3f2a9c1e-1b2c-4d5e-8f90-1234567890ab.txt'), 'City lights\nNeon rain');
  fs.writeFileSync(path.join(dl, 'Big file.zip.crdownload'), Buffer.alloc(6000));
  fs.writeFileSync(path.join(dl, 'invoice.pdf'), Buffer.alloc(6000));
  const before = sha(fresh);
  assert.ok(d.claims(fresh), 'AUTOPILOT leaves new Downloads songs to this'); assert.ok(!d.claims(old));
  for (let i = 0; i < 4; i++) { t += 5000; await d.scan(); }
  assert.equal(copied.length, 1); assert.equal(copied[0].name, 'Neon Rain.mp3');
  assert.deepEqual(fs.readdirSync(inbox).sort(), ['Neon Rain.mp3', 'Neon Rain.txt']);
  assert.equal(fs.readFileSync(path.join(inbox, 'Neon Rain.txt'), 'utf8'), 'City lights\nNeon rain');
  assert.equal(sha(fresh), before); assert.ok(fs.existsSync(old) && fs.existsSync(fresh), 'nothing in Downloads moved or changed');
  for (let i = 0; i < 3; i++) { t += 5000; await d.scan(); }
  assert.equal(copied.length, 1, 'copied once');
});

test('end to end: a test WAV dropped in the Suno inbox is measured and fixed by the Song Doctor, original untouched', { timeout: 300000 }, async () => {
  const root = freshDir('lib'); const ud = freshDir('ud'); const inbox = path.join(root, 'Suno inbox');
  for (const d of ['meta', 'lyrics', 'analysis', 'user', 'autopilot']) fs.mkdirSync(path.join(root, 'data', d), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'report.json'), '[]'); fs.mkdirSync(inbox);
  // a 25 s quiet "song" with a long silent start (things the Song Doctor fixes), untagged like a Suno WAV
  const M = "aevalsrc='(0.25*sin(2*PI*220*t)+0.15*sin(2*PI*277*t))*(0.55+0.45*abs(sin(2*PI*1*t)))|(0.25*sin(2*PI*221*t)+0.12*sin(2*PI*440*t))*(0.55+0.45*abs(sin(2*PI*1*t)))':s=44100:d=25";
  const staged = path.join(TMP, 'staged.wav'); ff('-f', 'lavfi', '-i', M, '-af', 'volume=-12dB,adelay=2500|2500', '-ac', '2', '-c:a', 'pcm_s16le', staged);
  const cover = path.join(TMP, 'cover.jpg'); ff('-f', 'lavfi', '-i', 'color=c=0x223366:s=3000x3000', '-frames:v', '1', cover);
  const pipeline = require('../services/pipeline');
  const jobs = [];
  const worker = { run: async (job) => { jobs.push(job.type); if (job.type === 'art') return { images: job.items.map((i) => ({ name: i.name, bytes: fs.readFileSync(cover) })) }; throw new Error('not used in this test: ' + job.type); }, openStream() { }, closeStream() { }, close() { } };
  pipeline.init({ root, userData: ud, worker, settings: () => ({ autoLyrics: false, autoVideos: false, autoFix: true, artistName: 'wilbous' }) });
  const w = createInboxWatcher({ dir: inbox, statePath: path.join(root, 'data', 'autopilot', 'suno-inbox.json'), stableMs: 600, groupGraceMs: 800, pollMs: 200, onSong: (i) => pipeline.importSuno(i.file, { ...i, source: 'inbox' }) });
  w.start();
  const lyrics = '[Verse]\nHeadlights on the highway\nSinging to the radio\n\n[Chorus]\nMidnight drive, midnight drive';
  fs.writeFileSync(path.join(inbox, 'Midnight Drive.txt'), lyrics);
  // the file arrives in pieces, like a download or a copy
  const target = path.join(inbox, 'Midnight Drive.wav'); const buf = fs.readFileSync(staged);
  for (let i = 0; i < 5; i++) { fs.appendFileSync(target, buf.subarray(i * Math.ceil(buf.length / 5), (i + 1) * Math.ceil(buf.length / 5))); await new Promise((r) => setTimeout(r, 250)); }
  const before = sha(target);
  const inboxJson = () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'autopilot', 'new-songs.json'), 'utf8'));
  for (let i = 0; i < 600; i++) {
    await new Promise((r) => setTimeout(r, 500));
    let e; try { e = inboxJson().find((x) => x.path === target); } catch { }
    if (e && ['done', 'error', 'duplicate'].includes(e.status) && !pipeline.status().running) break;
  }
  w.stop();
  const entries = inboxJson(); assert.equal(entries.length, 1, 'imported exactly once');
  assert.equal(entries[0].status, 'done', JSON.stringify(entries[0]));
  assert.equal(sha(target), before, 'the file in the Suno inbox is never changed'); assert.ok(fs.existsSync(target));
  const report = JSON.parse(fs.readFileSync(path.join(root, 'data', 'report.json'), 'utf8'));
  assert.equal(report.length, 1); const r = report[0];
  assert.equal(r.title, 'Midnight Drive'); assert.equal(r.device_path, target); assert.equal(r.lyrics_source, 'artist'); assert.equal(r.suno.source, 'inbox');
  assert.ok(Number.isFinite(r.lufs) && r.lufs < -20, 'measured (quiet test song): ' + r.lufs);
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'data', 'meta', r.id + '.json'), 'utf8'));
  assert.equal(meta.artist, 'wilbous');
  const doc = JSON.parse(fs.readFileSync(path.join(root, 'data', 'lyrics', r.id + '.json'), 'utf8'));
  assert.deepEqual(doc.lines.map((l) => l.text).filter((x) => !/^\[/.test(x)), ['Headlights on the highway', 'Singing to the radio', 'Midnight drive, midnight drive'], 'lyrics come from the .txt, nothing invented');
  const docres = JSON.parse(fs.readFileSync(path.join(root, 'data', 'doctor', r.id + '.json'), 'utf8'));
  assert.equal(docres.ok, true, JSON.stringify(docres.lines));
  const fixedDir = path.join(root, 'Songs', r.folder_name, 'MusicPilot fixed');
  const fixed = fs.readdirSync(fixedDir); assert.ok(fixed.some((f) => /\.wav$/i.test(f)) && fixed.some((f) => /\.mp3$/i.test(f)), fixed.join(', '));
  const L = await media.loudness(path.join(fixedDir, fixed.find((f) => /\.wav$/i.test(f))));
  assert.ok(Math.abs(+L.input_i + 14) < 1.5, 'fixed copy near −14 LUFS: ' + L.input_i);
  const t = await media.tags(path.join(fixedDir, fixed.find((f) => /\.mp3$/i.test(f))));
  assert.equal(t.artist, 'wilbous');
  assert.ok(!jobs.includes('render'), 'no videos while automatic videos are off');
  assert.ok(fs.existsSync(path.join(root, 'Songs', r.folder_name, 'release')), 'release master made');
  if (process.env.MP_TEST_SUMMARY) { fs.mkdirSync(process.env.MP_TEST_SUMMARY, { recursive: true }); fs.writeFileSync(path.join(process.env.MP_TEST_SUMMARY, 'suno-e2e.txt'), `Suno inbox end-to-end: ${r.title}, ${r.lufs} LUFS before, fixed ${L.input_i} LUFS\n${docres.lines.join('\n')}\n`); }
});
