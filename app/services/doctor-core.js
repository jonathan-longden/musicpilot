// Song Doctor core (shared by the Windows app and the Android app): one-click "Fix it" for a song file.
//
// check(file)  measures the things a distributor or streaming service cares about (all measured, never a judgement
//              of the music): loudness, true peak, clipping, silence at the start/end, abrupt start/end, DC offset,
//              mono / lopsided / out-of-phase stereo, sample rate and format, tags and cover art.
// fix(file)    runs every safe automatic fix in one go with the bundled ffmpeg, writes NEW files
//              (WAV 44.1 kHz 16-bit + 320 kbps MP3 + 3000x3000 cover), re-checks the result and returns a plain-English
//              before/after report. The original file is only ever read: never moved, changed or deleted.
//              If a fix would make any measured number worse, the new files are thrown away and the report says why.

// Platform-neutral: everything that touches ffmpeg or files goes through `io`:
//   io.ff(args) -> {code, err}          run ffmpeg, return exit code + log
//   io.ffOut(args) -> string            run ffmpeg, return what it wrote to '-' (stdout)
//   io.pcm(file, onChunk)               decode to interleaved stereo 44.1 kHz Float32Array chunks
//   io.exists/mkdir/rm/copy/writeText   file helpers;  io.path: join/dirname/basename/extname/resolve
//   io.soxr = false                     (optional) the ffmpeg build has no soxr resampler
(function (root) {
function createDoctor(io) {
const path = io.path;
const TARGET = { lufs: -14, tp: -1, sr: 44100 };
const LIMITS = {
  lufsTolerance: 1.0,     // within ±1 LU of −14 counts as fine
  leadSilence: 0.75,      // seconds of silence before the music that we trim
  tailSilence: 2.0,       // seconds of silence after the music that we trim
  silenceDb: -50,         // below this (dBFS, 10 ms windows) counts as silence / faint noise
  keepLead: 0.1,          // seconds of quiet kept before the first sound after trimming
  keepTail: 0.5,          // seconds kept (and faded) after the last sound
  dc: 0.002,              // |mean sample value| above this is a DC offset (≈ −54 dBFS)
  lopsided: 3.0,          // dB difference between left and right
  maxLimiting: 5.0,       // never squash peaks by more than this to reach −14 LUFS
  maxBoost: 18.0,         // never turn a song up by more than this (beyond that it's mostly noise being raised)
  endFade: 2.0,           // seconds of fade-out added when the song stops dead
  coverSize: 3000,
};
const AUDIO_EXT = ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.wma'];

// ---------- low-level ffmpeg helpers (through the platform adapter) ----------
const ff = (args) => io.ff(args);
async function ffOk(args) {
  const r = await ff(args);
  if (r.code !== 0) throw new Error('ffmpeg failed: ' + r.err.split('\n').filter(Boolean).slice(-2).join(' '));
  return r;
}
let soxr = null;
async function hasSoxr() {
  if (soxr === null) soxr = io.soxr === false ? false : /enable-libsoxr/.test(await io.ffOut(['-buildconf']).catch(() => ''));
  return soxr;
}
// All container tags (MP3 ID3, FLAC, WAV, M4A) via ffmetadata, incl. multi-line lyrics.
async function tags(file) {
  const out = await io.ffOut(['-v', 'error', '-i', file, '-f', 'ffmetadata', '-']);
  const t = {}; let key = null;
  for (let line of out.split('\n')) {
    if (!key) { if (!line || line.startsWith(';') || line.startsWith('[')) continue; const m = line.match(/^((?:\\.|[^=])+)=(.*)$/); if (!m) continue; key = m[1].replace(/\\(.)/g, '$1').toLowerCase(); line = m[2]; t[key] = ''; }
    const cont = /(^|[^\\])(\\\\)*\\$/.test(line);
    t[key] += line.replace(/\\$/, '').replace(/\\(.)/g, '$1') + (cont ? '\n' : '');
    if (!cont) key = null;
  }
  return t;
}
function suno(t) {
  const c = t.comment || t.comm || '';
  const m = c.match(/created=([0-9T:\-\.Z]+)/i), id = c.match(/id=([0-9a-f-]{20,})/i);
  return { isSuno: /suno/i.test(c), created: m ? m[1] : null, id: id ? id[1] : null };
}

// ---------- probing ----------
async function probe(file) {
  const { err } = await ff(['-i', file]);   // exits 1 ("no output file") but prints everything we need
  const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const a = err.match(/Stream #\d+:\d+[^\n]*?: Audio: ([^\s,]+)[^\n,]*, (\d+) Hz, ([^,\n]+), ([^,\s\n]+)(?: \((\d+) bit\))?(?:, (\d+) kb\/s)?/);
  const v = err.match(/Stream #\d+:\d+[^\n]*?: Video: ([^\s,]+)[^\n]*?, (\d+)x(\d+)[^\n]*/);
  if (!a) throw new Error('No audio found in this file (it may be damaged or not a song)');
  const codec = a[1], chText = a[3].trim();
  const channels = chText === 'mono' ? 1 : chText === 'stereo' ? 2 : (+(chText.match(/(\d+) channels/) || [])[1] || (/5\.1|6 channels/.test(chText) ? 6 : 2));
  const pcm = codec.match(/^pcm_([suf])(\d+)/);
  const lossless = !!pcm || /^(flac|alac|wavpack|ape|tta)$/.test(codec);
  const bits = pcm ? (+a[5] || +pcm[2]) : lossless ? (+a[5] || (/s16/.test(a[4]) ? 16 : /s32|s24/.test(a[4]) ? 24 : null)) : null;
  return {
    codec, container: path.extname(file).slice(1).toLowerCase(), sampleRate: +a[2], channels, bits, lossless, float: !!pcm && pcm[1] === 'f',
    bitrate: +(a[6] || 0) || null, duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : null,
    cover: v && /attached pic/.test(v[0]) ? { codec: v[1], w: +v[2], h: +v[3] } : null,
  };
}

// Streams the decoded audio (stereo, 44.1 kHz, 32-bit float) through a single pass of measurements.
async function measureSignal(file) {
    const SR = 44100, WIN = 441;   // 10 ms windows
    let n = 0, sL = 0, sR = 0, sLL = 0, sRR = 0, sLR = 0, peak = 0, overs = 0, clipEvents = 0, runL = 0, runR = 0;
    // per 10 ms window: sums and sums of squares per channel, so silence can be judged with any DC offset taken out
    let wSL = 0, wSR = 0, wQL = 0, wQR = 0, wN = 0; const wl = [], wr = [], ql = [], qr = [], wn = [];
    // io.pcm streams interleaved stereo 44.1 kHz samples as Float32Array chunks (whole frames)
    await io.pcm(file, (x) => {
      const frames = x.length >> 1;
      for (let i = 0; i < frames; i++) {
        const l = x[2 * i], r = x[2 * i + 1];
        sL += l; sR += r; sLL += l * l; sRR += r * r; sLR += l * r; n++;
        const al = Math.abs(l), ar = Math.abs(r); const m = al > ar ? al : ar;
        if (m > peak) peak = m;
        if (al >= 0.999) overs++; if (ar >= 0.999) overs++;
        if (al >= 0.995) { if (++runL === 3) clipEvents++; } else runL = 0;
        if (ar >= 0.995) { if (++runR === 3) clipEvents++; } else runR = 0;
        wSL += l; wSR += r; wQL += l * l; wQR += r * r;
        if (++wN === WIN) { wl.push(wSL); wr.push(wSR); ql.push(wQL); qr.push(wQR); wn.push(wN); wSL = wSR = wQL = wQR = 0; wN = 0; }
      }
    });
    {
      if (wN) { wl.push(wSL); wr.push(wSR); ql.push(wQL); qr.push(wQR); wn.push(wN); }
      if (!n) throw new Error('The file has no audio in it');
      const dcL = sL / n, dcR = sR / n;
      const win = wn.map((k, i) => Math.max(0, ((ql[i] - 2 * dcL * wl[i] + k * dcL * dcL) + (qr[i] - 2 * dcR * wr[i] + k * dcR * dcR)) / (2 * k)));
      const db = (x) => 10 * Math.log10(x + 1e-20);
      const winDb = win.map(db);
      const sil = LIMITS.silenceDb;
      let first = winDb.findIndex((v) => v > sil); if (first < 0) first = winDb.length;
      let last = winDb.length - 1; while (last >= 0 && winDb[last] <= sil) last--;
      const lead = first * WIN / SR, tail = Math.max(0, (winDb.length - 1 - last)) * WIN / SR;
      const avgDb = (a, b) => { const s = win.slice(Math.max(0, a), Math.max(Math.max(0, a) + 1, b)); return db(s.reduce((x, y) => x + y, 0) / Math.max(1, s.length)); };
      const startDb = first < winDb.length ? winDb[first] : -120;                        // first 10 ms of sound
      const riseDb = first < winDb.length ? avgDb(first + 1, first + 4) : -120;          // the 30 ms after that
      const endDb = last >= 0 ? avgDb(last - 19, last + 1) : -120;                       // last 200 ms of sound
      const refDb = last >= 0 ? avgDb(last - 500, last - 300) : -120;                    // 3–5 s before the end
      return ({
        frames: n, seconds: n / SR,
        dc: [sL / n, sR / n],
        balanceDb: 10 * Math.log10((sLL + 1e-20) / (sRR + 1e-20)),
        correlation: sLR / Math.sqrt(sLL * sRR + 1e-20),
        peakDb: 20 * Math.log10(peak + 1e-12), overs, clipEvents,
        lead, tail, startDb, endDb,
        // a "dead stop": the sound is still loud right at the very end of the file
        abruptEnd: tail < 0.05 && endDb > -45 && endDb > refDb - 12,
        abruptStart: lead < 0.02 && startDb > -45 && startDb > riseDb - 3,
        silentFile: first >= winDb.length,
      });
    }
}

async function loudness(file) {
  if (io.loudness) return io.loudness(file);   // e.g. ffmpeg.wasm, where loudnorm's summary is never printed
  const { err, code } = await ff(['-i', file, '-map', '0:a:0', '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-']);
  if (code !== 0) throw new Error('Could not measure loudness: ' + err.split('\n').filter(Boolean).slice(-1)[0]);
  const j = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
  const num = (x) => (x === '-inf' || x === 'inf' || x == null) ? -70 : +x;
  return { lufs: num(j.input_i), tp: num(j.input_tp), lra: num(j.input_lra) };
}

// ---------- tags ----------
function cleanTitle(t) {
  let s = String(t || '').replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').replace(/[“”"]/g, '').replace(/\s*\((official|lyric|audio|final|master|v\d+)[^)]*\)\s*$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s && s === s.toUpperCase() && /[A-Z]/.test(s)) s = s.toLowerCase().replace(/(^|\s|[-(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  return s || 'Untitled';
}
const yearOf = (s) => { const m = String(s || '').match(/\b(19[5-9]\d|20\d\d)\b/); return m ? m[1] : ''; };
function looksLikeMine(tags, artist) {
  const a = (tags.artist || '').toLowerCase().replace(/\.tv$/, '').trim(), me = String(artist || '').toLowerCase().trim();
  return !a || (me && (a === me || a.includes(me))) || suno(tags).isSuno;
}
function plannedTags(file, tags, opts) {
  const artist = (opts.artist || 'wilbous').trim();
  const mine = looksLikeMine(tags, artist);
  const rawTitle = tags.title || path.basename(file, path.extname(file));
  const title = (opts.title || cleanTitle(rawTitle)).trim();
  const su = suno(tags);
  const year = yearOf(tags.date) || yearOf(tags.year) || yearOf(tags.tdrc) || yearOf(su.created) || '';
  return { title, artist: mine ? artist : (tags.artist || ''), year, mine, titleWas: tags.title || '', artistWas: tags.artist || '', yearWas: yearOf(tags.date) || yearOf(tags.year) || '' };
}

// ---------- the check ----------
const f1 = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(1);
const secs = (x) => x.toFixed(1) + ' s';

async function check(file, opts = {}) {
  if (!(await io.exists(file))) throw new Error('File not found: ' + file);
  const info = await probe(file);
  const [sig, loud, tg] = await Promise.all([measureSignal(file), loudness(file), tags(file).catch(() => ({}))]);
  const t = plannedTags(file, tg, opts);
  const cover = await coverInfo(file, info, opts);
  const issues = [];
  const add = (id, auto, text, detail = '') => issues.push({ id, auto, text, detail });
  if (sig.silentFile) add('silent', false, 'The file is silent', 'There is no sound above −50 dBFS anywhere in it.');
  const dl = loud.lufs - TARGET.lufs;
  if (Math.abs(dl) > LIMITS.lufsTolerance) add('loudness', true, dl > 0 ? `Too loud: ${f1(loud.lufs)} LUFS (streaming target about −14)` : `Too quiet: ${f1(loud.lufs)} LUFS (streaming target about −14)`,
    dl > 0 ? 'Spotify and YouTube will turn it down anyway, and very loud masters tend to sound squashed after that.' : 'It will sound weaker than other songs in a playlist.');
  if (loud.tp > TARGET.tp) add('peaks', true, `Peaks too high: ${f1(loud.tp)} dBTP (should be −1.0 or lower)`, 'Peaks this high can crackle after Spotify/YouTube re-encode the song.');
  if (sig.clipEvents > 0 || sig.overs > 0) add('clipping', true, `Clipping: ${sig.clipEvents} clipped spot${sig.clipEvents === 1 ? '' : 's'}${sig.overs ? `, ${sig.overs} samples at or over full scale` : ''}`, 'Clipped spots sound harsh or crackly.');
  if (sig.lead > LIMITS.leadSilence) add('lead', true, `${secs(sig.lead)} of silence before the music starts`, 'Listeners think the song is broken; distributors may reject long silence.');
  if (sig.tail > LIMITS.tailSilence) add('tail', true, `${secs(sig.tail)} of silence or faint noise after the music ends`);
  if (sig.abruptStart) add('start', true, 'Starts abruptly (can click at the very start)');
  if (sig.abruptEnd) add('end', true, 'Stops dead at the end (sounds cut off)');
  const dcMax = Math.max(Math.abs(sig.dc[0]), Math.abs(sig.dc[1]));
  if (dcMax > LIMITS.dc) add('dc', true, `DC offset: ${dcMax.toFixed(4)} (should be close to 0)`, 'Wastes headroom and can cause clicks at edits.');
  if (info.channels === 1) add('mono', true, 'Mono file (one channel): distributors expect stereo');
  else if (info.channels > 2) add('channels', true, `${info.channels} channels: distributors expect stereo`);
  else {
    if (sig.correlation < -0.3) add('phase', sig.correlation < -0.5, `Left and right are out of phase (correlation ${sig.correlation.toFixed(2)})`, 'On a phone speaker or in mono the song can almost disappear.');
    if (Math.abs(sig.balanceDb) > LIMITS.lopsided) add('balance', true, `Lopsided: ${Math.abs(sig.balanceDb).toFixed(1)} dB louder on the ${sig.balanceDb > 0 ? 'left' : 'right'}`);
    if (sig.correlation > 0.998 && Math.abs(sig.balanceDb) < 0.2) issues.push({ id: 'dualmono', auto: false, info: true, text: 'Sounds mono (left and right are identical)', detail: 'Not an error, just narrow. Nothing changed: widening is a creative choice.' });
  }
  if (info.sampleRate !== TARGET.sr || !(info.lossless && info.bits === 16 && info.container === 'wav')) {
    const low = info.sampleRate < TARGET.sr;
    add('format', true, `Format: ${info.codec.toUpperCase().replace(/^PCM_/, 'PCM ')} ${+(info.sampleRate / 1000).toFixed(2)} kHz${info.bits ? ' ' + info.bits + '-bit' : ''} (distributors want WAV 44.1 kHz 16-bit)`,
      low ? `At ${info.sampleRate} Hz the top end is missing. MusicPilot can convert it, but it can't add back detail that was never there: re-download from Suno in higher quality if you can.`
        : info.lossless ? '' : 'MusicPilot makes a WAV copy. It can\'t add back detail lost in the MP3, but it\'s the format distributors ask for.');
  }
  if (!t.titleWas) add('title', true, `No title tag (will use "${t.title}")`);
  else if (t.titleWas !== t.title) add('title', true, `Messy title tag "${t.titleWas}" (will be "${t.title}")`);
  if (t.mine && (t.artistWas || '').trim() !== t.artist) add('artist', true, t.artistWas ? `Artist tag is "${t.artistWas}" (will be "${t.artist}")` : `No artist tag (will be "${t.artist}")`);
  if (!t.mine) issues.push({ id: 'artist-other', auto: false, info: true, text: `Artist tag is "${t.artistWas}": left as it is`, detail: 'This file doesn\'t look like one of your Suno songs, so MusicPilot won\'t put your name on it.' });
  if (!t.yearWas && t.year) add('year', true, `No year tag (will be ${t.year}, from the Suno creation date)`);
  else if (!t.year) add('year', false, 'No year tag, and no Suno date to take it from', 'Add the year yourself in the release details.');
  if (!cover.src) add('cover', false, 'No cover art', 'Distributors need a 3000×3000 cover. MusicPilot makes one when it builds the lyric video and release pack.');
  else if (cover.w !== LIMITS.coverSize || cover.h !== LIMITS.coverSize) add('cover', true, `Cover art is ${cover.w}×${cover.h} (distributors want 3000×3000)`, cover.w < LIMITS.coverSize ? 'It will be enlarged, which can look a bit soft. Use a bigger original if you have one.' : '');
  else if (!info.cover && info.container !== 'wav') add('cover-embed', true, 'Cover art not embedded in the file');
  return { file, info, loudness: loud, signal: sig, tags: t, cover, issues, fixable: issues.filter((i) => i.auto).length, checked: new Date().toISOString() };
}

// Where the cover comes from: a 3000x3000 cover from the library (best), else the picture embedded in the file.
async function coverInfo(file, info, opts) {
  if (opts.coverPath && await io.exists(opts.coverPath)) {
    try { const p = await probeImage(opts.coverPath); return { src: opts.coverPath, from: 'library', ...p }; } catch { }
  }
  if (info.cover) return { src: file, from: 'embedded', w: info.cover.w, h: info.cover.h };
  return { src: null };
}
async function probeImage(f) {
  const { err } = await ff(['-i', f]);
  const v = err.match(/Video: [^\n]*?, (\d+)x(\d+)/); if (!v) throw new Error('not an image');
  return { w: +v[1], h: +v[2] };
}

// ---------- the fix ----------
async function freeName(dir, base, ext) {
  let p = path.join(dir, base + ext);
  for (let k = 2; await io.exists(p); k++) p = path.join(dir, `${base} ${k}${ext}`);
  return p;
}
const safeName = (t) => String(t || 'Untitled').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[.\s]+$/, '').slice(0, 80) || 'Untitled';
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function fix(file, opts = {}) {
  const outDir = opts.outDir || path.join(path.dirname(file), 'MusicPilot fixed');
  const before = await check(file, opts);
  const todo = new Set(before.issues.filter((i) => i.auto).map((i) => i.id));
  if (!todo.size) return { ok: true, skipped: true, file, before, lines: ['Nothing to fix: every check passed, so no new files were made.'], needsYou: needsYouLines(before) };
  if (before.signal.silentFile) throw new Error('The file is silent, so there is nothing to fix');
  await io.mkdir(outDir);
  const t = before.tags, sig = before.signal, info = before.info;
  const base = safeName(`${t.title} (fixed)`);
  const outWav = await freeName(outDir, base, '.wav');
  const stem = outWav.slice(0, -4);
  const outMp3 = stem + '.mp3', outCover = stem.replace(/\(fixed\)( \d+)?$/, (m, k) => `cover 3000x3000${k || ''}`) + '.jpg', outTxt = stem + ' - fix report.txt', outJson = stem + ' - fix report.json';
  for (const o of [outWav, outMp3, outCover]) if (same(o, file)) throw new Error('Refusing to write over the original file');
  const tmp = path.join(outDir, `.musicpilot-${Math.random().toString(36).slice(2)}-${Date.now()}.wav`);
  const made = [];
  const resampler = (await hasSoxr()) ? ':resampler=soxr:precision=28' : '';
  try {
    // ---- pass 1: clean-up (channels, sample rate, trim, DC, phase, balance, de-clip) into a 32-bit float temp file ----
    const pre = [];
    if (info.channels === 1) pre.push('pan=stereo|c0=c0|c1=c0');
    else if (info.channels > 2) pre.push('aformat=channel_layouts=stereo');
    pre.push(`aresample=${TARGET.sr}${resampler}`);
    let start = 0, end = sig.seconds;
    if (todo.has('lead')) start = Math.max(0, sig.lead - LIMITS.keepLead);
    if (todo.has('tail')) end = Math.min(sig.seconds, sig.seconds - sig.tail + LIMITS.keepTail);
    if (start > 0 || end < sig.seconds) pre.push(`atrim=start=${start.toFixed(3)}:end=${end.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
    const dc = todo.has('dc') ? sig.dc : [0, 0];
    const flipR = todo.has('phase');
    let gL = 1, gR = 1;
    if (todo.has('balance')) { const half = sig.balanceDb / 2; gL = Math.pow(10, -half / 20); gR = Math.pow(10, half / 20); }
    if (dc[0] || dc[1] || flipR || gL !== 1) {
      const e = (v, d, g) => `(${v}-(${d.toFixed(7)}))*${g.toFixed(6)}`;
      pre.push(`aeval='${e('val(0)', dc[0], gL)}|${flipR ? '-' : ''}${e('val(1)', dc[1], gR)}':c=same`);
    }
    // repair flat-topped clipping only where it is real and repairable: lossless source (MP3 decoding blurs the flat tops,
    // and repairing those is slow and guesswork) and not so heavily clipped that the "repair" would be invention
    const declip = todo.has('clipping') && info.lossless && sig.clipEvents >= 3 && sig.clipEvents / Math.max(1, sig.seconds / 60) <= 15000;
    if (declip) pre.push('adeclip');
    await ffOk(['-y', '-v', 'error', '-i', file, '-map', '0:a:0', '-af', pre.join(','), '-c:a', 'pcm_f32le', tmp]);

    // ---- pass 2: measure the cleaned audio, then set loudness/peaks, add fades, dither to 16-bit WAV ----
    const mid = await loudness(tmp);
    const dur = end - start;
    let gain = 0, limited = false, capped = false;
    const needLevel = todo.has('loudness') || todo.has('peaks') || todo.has('clipping') || Math.abs(mid.lufs - TARGET.lufs) > LIMITS.lufsTolerance || mid.tp > TARGET.tp;
    if (needLevel) {
      gain = Math.abs(mid.lufs - TARGET.lufs) > 0.3 ? TARGET.lufs - mid.lufs : 0;
      if (!todo.has('loudness') && Math.abs(mid.lufs - TARGET.lufs) <= LIMITS.lufsTolerance) gain = 0;   // loudness already fine: only tame the peaks
      let over = mid.tp + gain - (TARGET.tp - 0.2);
      if (gain > LIMITS.maxBoost) { over -= gain - LIMITS.maxBoost; gain = LIMITS.maxBoost; capped = true; }
      if (over > LIMITS.maxLimiting) { gain -= over - LIMITS.maxLimiting; over = LIMITS.maxLimiting; capped = true; }
      limited = over > 0;
    }
    const post = [];
    if (gain) post.push(`volume=${gain.toFixed(2)}dB`);
    if (limited) post.push(`aresample=${TARGET.sr * 4}${resampler}`, `alimiter=limit=${Math.pow(10, (TARGET.tp - 0.3) / 20).toFixed(4)}:attack=1:release=60:level=false:latency=true`, `aresample=${TARGET.sr}${resampler}`);
    const fadeIn = todo.has('start') || start > 0 ? 0.02 : 0;
    let fadeOut = 0;
    if (todo.has('end')) fadeOut = Math.min(LIMITS.endFade, dur / 4);
    else if (todo.has('tail')) fadeOut = LIMITS.keepTail;
    if (fadeIn) post.push(`afade=t=in:st=0:d=${fadeIn}`);
    if (fadeOut) post.push(`afade=t=out:st=${Math.max(0, dur - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`);
    post.push('aresample=osf=s16:dither_method=triangular_hp');
    const meta = ['-map_metadata', '-1', '-metadata', `title=${t.title}`, ...(t.artist ? ['-metadata', `artist=${t.artist}`] : []), ...(t.year ? ['-metadata', `date=${t.year}`] : [])];
    await ffOk(['-y', '-v', 'error', '-i', tmp, '-af', post.join(','), '-ar', String(TARGET.sr), '-c:a', 'pcm_s16le', ...meta, outWav]); made.push(outWav);

    // ---- cover art: 3000x3000 JPG (square crop, enlarged only if smaller) ----
    let coverFile = null; const cv = before.cover;
    if (cv.src) {
      const args = ['-y', '-v', 'error', '-i', cv.src, '-map', cv.from === 'embedded' ? '0:v:0' : '0:v:0', '-frames:v', '1',
        '-vf', `scale=${LIMITS.coverSize}:${LIMITS.coverSize}:force_original_aspect_ratio=increase:flags=lanczos,crop=${LIMITS.coverSize}:${LIMITS.coverSize}`, '-q:v', '2', outCover];
      if (cv.from === 'library' && cv.w === LIMITS.coverSize && cv.h === LIMITS.coverSize && /\.jpe?g$/i.test(cv.src)) await io.copy(cv.src, outCover);
      else await ffOk(args);
      coverFile = outCover; made.push(outCover);
    }

    // ---- MP3 320k with tags (+ lyrics kept from the original) and cover ----
    const srcTags = await tags(file).catch(() => ({}));
    const lyr = srcTags['lyrics-eng'] || srcTags.lyrics || srcTags.unsyncedlyrics || '';
    const mp3 = async (pre) => {
      const a = ['-y', '-v', 'error', '-i', outWav]; if (coverFile) a.push('-i', coverFile);
      a.push('-map', '0:a'); if (coverFile) a.push('-map', '1:v', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
      if (pre) a.push('-af', pre);
      a.push('-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3', ...meta, ...(lyr ? ['-metadata', `lyrics=${lyr}`] : []), outMp3);
      await ffOk(a);
    };
    await mp3(''); made.push(outMp3);
    let mp3Loud = await loudness(outMp3);
    if (mp3Loud.tp > TARGET.tp) { await mp3(`volume=${(TARGET.tp - 0.1 - mp3Loud.tp).toFixed(2)}dB`); mp3Loud = await loudness(outMp3); }

    // ---- re-check and compare: nothing may get worse ----
    const after = await check(outWav, { ...opts, coverPath: coverFile || opts.coverPath, title: t.title, artist: opts.artist });
    const A = after.signal, B = sig;
    const worse = [];
    const dB = Math.abs(before.loudness.lufs - TARGET.lufs), dA = Math.abs(after.loudness.lufs - TARGET.lufs);
    if (dA > Math.max(dB, LIMITS.lufsTolerance) + 0.05) worse.push(`loudness moved further from −14 (${f1(before.loudness.lufs)} → ${f1(after.loudness.lufs)} LUFS)`);
    if (after.loudness.tp > Math.max(before.loudness.tp, TARGET.tp) + 0.1) worse.push(`peaks went up (${f1(before.loudness.tp)} → ${f1(after.loudness.tp)} dBTP)`);
    if (A.clipEvents > B.clipEvents) worse.push(`more clipping (${B.clipEvents} → ${A.clipEvents})`);
    if (A.lead > Math.max(B.lead, LIMITS.leadSilence) + 0.05) worse.push('more silence at the start');
    if (A.tail > Math.max(B.tail, LIMITS.tailSilence) + 0.05) worse.push('more silence at the end');
    const expectLen = dur; if (Math.abs(A.seconds - expectLen) > 0.25) worse.push(`length changed unexpectedly (${B.seconds.toFixed(1)} s → ${A.seconds.toFixed(1)} s)`);
    if (Math.max(Math.abs(A.dc[0]), Math.abs(A.dc[1])) > Math.max(Math.abs(B.dc[0]), Math.abs(B.dc[1]), LIMITS.dc)) worse.push('more DC offset');
    if (info.channels === 2 && Math.abs(A.balanceDb) > Math.max(Math.abs(B.balanceDb), LIMITS.lopsided) + 0.2) worse.push('left/right got more lopsided');
    if (mp3Loud.tp > TARGET.tp + 0.2) worse.push(`MP3 peaks too high (${f1(mp3Loud.tp)} dBTP)`);
    if (worse.length) {
      for (const f of made) await io.rm(f);
      return { ok: false, file, before, after, worse, lines: ['No new files kept: the fix would have made things worse (' + worse.join('; ') + '). Your original is untouched.'], needsYou: needsYouLines(before) };
    }

    // ---- plain-English report ----
    const lines = [];
    if (todo.has('loudness') || gain) lines.push(`Loudness: was ${f1(before.loudness.lufs)} LUFS, now ${f1(after.loudness.lufs)} LUFS (target −14)` + (capped ? '. Stopped short of −14 so the song isn\'t squashed or its background noise blown up.' : ''));
    else lines.push(`Loudness was already fine (${f1(before.loudness.lufs)} LUFS): left as it was`);
    if (todo.has('peaks') || limited || before.loudness.tp > TARGET.tp) lines.push(`Peaks: was ${f1(before.loudness.tp)} dBTP, now ${f1(after.loudness.tp)} dBTP in the WAV and ${f1(mp3Loud.tp)} dBTP in the MP3 (limit −1.0)`);
    if (todo.has('clipping')) lines.push(`Clipping: was ${B.clipEvents} clipped spot${B.clipEvents === 1 ? '' : 's'}${B.overs ? ` and ${B.overs} samples at full scale` : ''}, now ${A.clipEvents} and ${A.overs}` + (declip ? ' (flat-topped spots repaired, then peaks lowered)' : ' (peaks lowered; damage already baked into the recording can\'t be fully undone)'));
    if (start > 0) lines.push(`Trimmed ${secs(start)} of silence from the start`);
    if (todo.has('tail')) lines.push(`Trimmed ${secs(B.seconds - end)} of silence/noise from the end, with a short fade`);
    if (todo.has('start')) lines.push('Added a tiny 20 ms fade-in so the start doesn\'t click');
    if (todo.has('end')) lines.push(`Added a ${fadeOut.toFixed(1)} s fade-out because the song stopped dead`);
    if (todo.has('dc')) lines.push(`Removed DC offset: was ${Math.max(Math.abs(B.dc[0]), Math.abs(B.dc[1])).toFixed(4)}, now ${Math.max(Math.abs(A.dc[0]), Math.abs(A.dc[1])).toFixed(4)}`);
    if (todo.has('mono')) lines.push('Converted mono to stereo (same sound in both speakers)');
    if (todo.has('channels')) lines.push(`Mixed ${info.channels} channels down to stereo`);
    if (todo.has('phase')) lines.push(`Fixed out-of-phase channels: correlation was ${B.correlation.toFixed(2)}, now ${A.correlation.toFixed(2)}`);
    if (todo.has('balance')) lines.push(`Balanced left/right: was ${Math.abs(B.balanceDb).toFixed(1)} dB lopsided, now ${Math.abs(A.balanceDb).toFixed(1)} dB`);
    if (todo.has('format')) lines.push(`Format: was ${info.codec.toUpperCase().replace(/^PCM_/, 'PCM ')} ${info.sampleRate} Hz, now WAV 44,100 Hz 16-bit + MP3 320 kbps` + (info.sampleRate < TARGET.sr ? ' (converting can\'t add back the treble a low-quality file never had)' : ''));
    const tagBits = [`title "${t.title}"`]; if (t.artist) tagBits.push(`artist "${t.artist}"`); if (t.year) tagBits.push(`year ${t.year}`);
    if (['title', 'artist', 'year'].some((k) => todo.has(k))) lines.push('Tags written: ' + tagBits.join(', ') + (lyr ? ' (lyrics kept in the MP3)' : ''));
    if (coverFile) lines.push(before.cover.w === LIMITS.coverSize && before.cover.h === LIMITS.coverSize ? 'Cover: 3000×3000 JPG saved and embedded in the MP3'
      : `Cover: ${before.cover.w}×${before.cover.h} → 3000×3000 JPG, embedded in the MP3` + (before.cover.w < LIMITS.coverSize ? ' (enlarged, so it may look a little soft)' : ''));
    const needsYou = needsYouLines(before);
    const result = { ok: true, file, outDir, files: { wav: outWav, mp3: outMp3, cover: coverFile, report: outTxt }, before: slim(before), after: slim(after), mp3: mp3Loud, lines, needsYou, fixed: new Date().toISOString() };
    await io.writeText(outTxt, reportText(result));
    await io.writeText(outJson, JSON.stringify(result, null, 1));
    return result;
  } catch (e) {
    for (const f of made) await io.rm(f).catch(() => { });
    throw e;
  } finally { await io.rm(tmp).catch(() => { }); }
}

function needsYouLines(c) { return c.issues.filter((i) => !i.auto && !i.info).map((i) => i.text + (i.detail ? ': ' + i.detail : '')); }
function slim(c) { return { info: c.info, loudness: c.loudness, signal: c.signal, tags: c.tags, cover: c.cover, issues: c.issues }; }
function reportText(r) {
  return `MUSICPILOT FIX REPORT\n${'='.repeat(60)}\nOriginal (not changed): ${r.file}\nFixed on: ${new Date(r.fixed).toLocaleString('en-GB')}\n\nNEW FILES\n  ${path.basename(r.files.wav)}  (WAV 44.1 kHz 16-bit: upload this to your distributor)\n  ${path.basename(r.files.mp3)}  (MP3 320 kbps, tagged, with cover)\n${r.files.cover ? '  ' + path.basename(r.files.cover) + '  (cover art 3000×3000)\n' : ''}\nWHAT CHANGED\n${r.lines.map((l) => '  • ' + l).join('\n')}\n${r.needsYou.length ? '\nSTILL NEEDS YOU\n' + r.needsYou.map((l) => '  • ' + l).join('\n') + '\n' : ''}\nMusicPilot only measures things it can measure (levels, silence, format, tags). It doesn't judge the music itself.\n`;
}


return { check, fix, probe, measureSignal, loudness, tags, suno, cleanTitle, reportText, TARGET, LIMITS };
}
if (typeof module !== 'undefined' && module.exports) module.exports = { createDoctor };
else root.MPDoctorCore = { createDoctor };
})(typeof self !== 'undefined' ? self : this);
