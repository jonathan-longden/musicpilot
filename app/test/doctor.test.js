// Song Doctor tests: makes broken test songs with ffmpeg, runs "Fix it" on each and checks the measured numbers.
// Run with:  npm test      (needs ffmpeg on PATH, or MP_FFMPEG=path\to\ffmpeg.exe)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const media = require('../services/media');
const doctor = require('../services/doctor');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-doctor-'));
const OUT = path.join(DIR, 'MusicPilot fixed');
const ff = (...args) => { const r = spawnSync(media.ffmpegPath(), ['-hide_banner', '-nostdin', '-v', 'error', '-y', ...args]); if (r.status !== 0) throw new Error(String(r.stderr)); };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const RESULTS = [];

// a 30 s "song": chords with a pulsing envelope plus a little pink noise, different in left and right
const MUSIC = "aevalsrc='(0.25*sin(2*PI*220*t)+0.15*sin(2*PI*277*t)+0.12*sin(2*PI*330*t))*(0.55+0.45*abs(sin(2*PI*1*t)))|(0.25*sin(2*PI*220*t+0.3)+0.15*sin(2*PI*277*t)+0.12*sin(2*PI*440*t))*(0.55+0.45*abs(sin(2*PI*1*t+0.2)))':s=44100:d=30";
function song(name, { af = '', codec = ['-c:a', 'pcm_s16le'], ar = 44100, ac = 2, tags = [] } = {}) {
  const f = path.join(DIR, name);
  ff('-f', 'lavfi', '-i', MUSIC, '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.03:d=30:r=44100',
    '-filter_complex', `[1]pan=stereo|c0=c0|c1=c0[n];[0][n]amix=inputs=2:normalize=0${af ? ',' + af : ''}[o]`, '-map', '[o]',
    '-ar', String(ar), '-ac', String(ac), ...codec, ...tags, f);
  return f;
}
const has = (c, id) => c.issues.some((i) => i.id === id && i.auto);
async function fixAndCheck(f, opts = {}) {
  const before = sha(f);
  const r = await doctor.fix(f, { outDir: OUT, artist: 'wilbous', ...opts });
  assert.equal(sha(f), before, 'the original file must not change');
  assert.ok(fs.existsSync(f), 'the original file must still exist');
  RESULTS.push({ name: path.basename(f), lines: r.lines, ok: r.ok, skipped: r.skipped || false });
  return r;
}

test('too loud + clipped MP3 → −14 LUFS, peaks ≤ −1 dBTP, no clipping, WAV 44.1/16 + MP3', async () => {
  const f = song('loud clipped.mp3', { af: 'volume=9dB', codec: ['-c:a', 'libmp3lame', '-b:a', '192k'], tags: ['-metadata', 'title=LOUD SONG (final) 🔥'] });
  const c = await doctor.check(f);
  assert.ok(c.loudness.lufs > -11, 'test file should be too loud: ' + c.loudness.lufs);
  assert.ok(has(c, 'loudness') && has(c, 'peaks') && has(c, 'clipping') && has(c, 'format') && has(c, 'title') && has(c, 'artist'));
  const r = await fixAndCheck(f);
  assert.equal(r.ok, true, JSON.stringify(r.worse));
  assert.ok(Math.abs(r.after.loudness.lufs + 14) <= 0.5, 'after LUFS ' + r.after.loudness.lufs);
  assert.ok(r.after.loudness.tp <= -1.0, 'after TP ' + r.after.loudness.tp);
  assert.ok(r.mp3.tp <= -0.9, 'mp3 TP ' + r.mp3.tp);
  assert.equal(r.after.signal.clipEvents, 0);
  const wav = await doctor.probe(r.files.wav);
  assert.equal(wav.sampleRate, 44100); assert.equal(wav.bits, 16); assert.equal(wav.codec, 'pcm_s16le'); assert.equal(wav.channels, 2);
  const mp3 = await doctor.probe(r.files.mp3);
  assert.equal(mp3.codec, 'mp3'); assert.ok(mp3.bitrate >= 315, 'mp3 bitrate ' + mp3.bitrate);
  const t = await media.tags(r.files.mp3);
  assert.equal(t.title, 'Loud Song'); assert.equal(t.artist, 'wilbous');
  assert.ok(fs.existsSync(r.files.report));
});

test('too quiet WAV → raised to about −14 LUFS without going over −1 dBTP', async () => {
  const f = song('too quiet.wav', { af: 'volume=-14dB' });
  const r = await fixAndCheck(f, { title: 'Too Quiet' });
  assert.ok(r.before.loudness.lufs < -20, 'before ' + r.before.loudness.lufs);
  assert.ok(r.after.loudness.lufs > -15.1 && r.after.loudness.lufs < -13.5, 'after ' + r.after.loudness.lufs);
  assert.ok(r.after.loudness.tp <= -1.0);
});

test('almost silent file is only turned up by 18 dB at most (no blowing up the noise)', async () => {
  const f = song('nearly silent.wav', { af: 'volume=-32dB' });
  const r = await fixAndCheck(f);
  const gainUsed = r.after.loudness.lufs - r.before.loudness.lufs;
  assert.ok(gainUsed <= 18.3 && gainUsed >= 17, 'gain ' + gainUsed);
  assert.ok(r.lines.some((l) => /Stopped short of −14/.test(l)));
});

test('long silence at start and end → trimmed, with fades', async () => {
  const f = song('silence.wav', { af: 'volume=-2dB,adelay=4000|4000,apad=pad_dur=6' });
  const c = await doctor.check(f);
  assert.ok(c.signal.lead > 3.8 && c.signal.lead < 4.2, 'lead ' + c.signal.lead);
  assert.ok(c.signal.tail > 5.5, 'tail ' + c.signal.tail);
  const r = await fixAndCheck(f);
  assert.ok(r.after.signal.lead <= 0.15, 'lead after ' + r.after.signal.lead);
  assert.ok(r.after.signal.tail <= 0.6, 'tail after ' + r.after.signal.tail);
  assert.ok(Math.abs(r.after.signal.seconds - 30.6) < 0.2, 'length after ' + r.after.signal.seconds);
  assert.ok(r.lines.some((l) => /Trimmed 3\.9 s of silence from the start/.test(l)), r.lines.join('\n'));
});

test('DC offset → removed', async () => {
  const f = song('dc offset.wav', { af: 'volume=-6dB,dcshift=0.05' });
  const c = await doctor.check(f);
  assert.ok(Math.abs(c.signal.dc[0] - 0.05) < 0.003, 'dc before ' + c.signal.dc);
  const r = await fixAndCheck(f);
  assert.ok(Math.max(...r.after.signal.dc.map(Math.abs)) < 0.0005, 'dc after ' + r.after.signal.dc);
});

test('DC offset hiding silence at the start → both fixed (silence judged with DC taken out)', async () => {
  const f = song('dc and silence.wav', { af: 'volume=-6dB,adelay=3000|3000,dcshift=0.03' });
  const c = await doctor.check(f);
  assert.ok(has(c, 'dc') && has(c, 'lead'), JSON.stringify(c.issues.map((i) => i.id)));
  const r = await fixAndCheck(f);
  assert.equal(r.ok, true, JSON.stringify(r.worse));
  assert.ok(r.after.signal.lead <= 0.15, 'lead after ' + r.after.signal.lead);
});

test('mono file → stereo', async () => {
  const f = song('mono.wav', { ac: 1 });
  const c = await doctor.check(f); assert.equal(c.info.channels, 1); assert.ok(has(c, 'mono'));
  const r = await fixAndCheck(f);
  assert.equal(r.after.info.channels, 2);
});

test('22 kHz file → 44.1 kHz, with an honest note', async () => {
  const f = song('low rate.wav', { ar: 22050 });
  const r = await fixAndCheck(f);
  assert.equal(r.before.info.sampleRate, 22050); assert.equal(r.after.info.sampleRate, 44100);
  assert.ok(r.lines.some((l) => /can't add back/.test(l)));
  assert.ok(Math.abs(r.after.signal.seconds - 30) < 0.1);
});

test('lopsided stereo → balanced', async () => {
  const f = song('lopsided.wav', { af: 'pan=stereo|c0=c0|c1=0.4*c1' });
  const c = await doctor.check(f); assert.ok(c.signal.balanceDb > 6, 'balance ' + c.signal.balanceDb);
  const r = await fixAndCheck(f);
  assert.ok(Math.abs(r.after.signal.balanceDb) < 0.5, 'balance after ' + r.after.signal.balanceDb);
});

test('out-of-phase channels → fixed', async () => {
  const f = song('phase.wav', { af: 'pan=stereo|c0=c0|c1=-1*c0' });
  const c = await doctor.check(f); assert.ok(c.signal.correlation < -0.9);
  const r = await fixAndCheck(f);
  assert.ok(r.after.signal.correlation > 0.9, 'corr after ' + r.after.signal.correlation);
});

test('song that stops dead → fade-out added', async () => {
  const f = song('abrupt end.wav', { af: 'volume=-3dB' });
  const c = await doctor.check(f); assert.ok(has(c, 'end'), JSON.stringify(c.signal));
  const r = await fixAndCheck(f);
  assert.ok(r.after.signal.endDb < c.signal.endDb - 10, `end level ${c.signal.endDb} -> ${r.after.signal.endDb}`);
  assert.ok(!r.after.issues.some((i) => i.id === 'end'));
});

test('a song with nothing wrong is left alone (no files made)', async () => {
  // fully fixed output from the first test, re-checked as a "new" song
  const good = path.join(DIR, 'already good.wav');
  const src = fs.readdirSync(OUT).find((x) => /^Too Quiet \(fixed\)\.wav$/.test(x));
  fs.copyFileSync(path.join(OUT, src), good);
  const r = await fixAndCheck(good, { title: 'Too Quiet', year: '' });
  assert.equal(r.skipped, true, JSON.stringify(r.before && r.before.issues));
});

test('someone else\'s song keeps its artist tag', async () => {
  const f = song('other artist.mp3', { codec: ['-c:a', 'libmp3lame', '-b:a', '320k'], tags: ['-metadata', 'artist=Somebody Else', '-metadata', 'title=Their Song'] });
  const c = await doctor.check(f, { artist: 'wilbous' });
  assert.equal(c.tags.artist, 'Somebody Else'); assert.ok(!has(c, 'artist'));
});

test('cover art: small embedded picture → 3000×3000 JPG embedded in the MP3', async () => {
  const img = path.join(DIR, 'small.jpg'); ff('-f', 'lavfi', '-i', 'color=c=purple:s=1024x1024', '-frames:v', '1', img);
  const f = path.join(DIR, 'with cover.mp3');
  ff('-i', song('cover src.wav', { af: 'volume=-6dB' }), '-i', img, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '320k', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', '-metadata', 'title=Cover Test', '-metadata', 'artist=wilbous', '-metadata', 'comment=made with suno; created=2026-05-01T10:00:00Z', f);
  const c = await doctor.check(f);
  assert.equal(c.cover.w, 1024); assert.ok(has(c, 'cover')); assert.equal(c.tags.year, '2026');
  const r = await fixAndCheck(f);
  const p = await doctor.probe(r.files.mp3);
  assert.deepEqual([p.cover.w, p.cover.h], [3000, 3000]);
  assert.ok(fs.existsSync(r.files.cover));
  assert.equal((await media.tags(r.files.mp3)).date, '2026');
});

test('fixing twice never overwrites earlier output', async () => {
  const f = path.join(DIR, 'dc offset.wav');
  const r = await fixAndCheck(f);
  assert.match(path.basename(r.files.wav), /\(fixed\) 2\.wav$/);
  assert.ok(doctor.alreadyFixed(f, OUT));
});

test.after(() => {
  const summary = path.join(process.env.MP_TEST_SUMMARY || DIR, 'doctor-results.txt');
  fs.mkdirSync(path.dirname(summary), { recursive: true });
  fs.writeFileSync(summary, RESULTS.map((r) => `## ${r.name}${r.skipped ? ' (skipped: nothing to fix)' : ''}\n${r.lines.map((l) => '  - ' + l).join('\n')}`).join('\n\n') + '\n');
  console.log('\nBefore/after summary written to ' + summary);
  if (!process.env.MP_KEEP_TEST_FILES) fs.rmSync(DIR, { recursive: true, force: true });
});
