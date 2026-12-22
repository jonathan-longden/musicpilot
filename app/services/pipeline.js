// Auto-import: when AUTOPILOT's watcher finds a new song, this makes everything for it on your PC:
//   lyric timing -> artwork -> release master -> full lyric video + 30 s and 15 s Shorts -> captions and release sheet.
// Nothing is uploaded or published here. A new song stays "New — awaiting review" until you approve it.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const media = require('./media');
const analyse = require('./analyse');
const lyrics = require('./lyrics');

const MODEL = 'Xenova/whisper-small';
const MODEL_FILES = [
  ['config.json'], ['generation_config.json'], ['preprocessor_config.json'], ['tokenizer.json'], ['tokenizer_config.json'],
  ['onnx/encoder_model_quantized.onnx', 92324809], ['onnx/decoder_model_merged_quantized.onnx', 156780950],
];
const THEMES = require('../data/themes.json');

let ROOT = null, USERDATA = null, worker = null, notify = () => { }, onChange = () => { }, log = () => { }, settings = () => ({});
let running = false; const queue = []; let current = null;

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 1)); fs.renameSync(f + '.tmp', f); };
const inboxPath = () => path.join(ROOT, 'data', 'autopilot', 'new-songs.json');
const D = (...a) => path.join(ROOT, 'data', ...a);

function init(o) { ROOT = o.root; USERDATA = o.userData; worker = o.worker; notify = o.notify || notify; onChange = o.onChange || onChange; log = o.log || log; settings = o.settings || settings; }

// ---------- names ----------
function cleanTitle(t) {
  let s = String(t || '').replace(/\p{Extended_Pictographic}|️/gu, '').replace(/[“”"]/g, '').replace(/\s*\((official|lyric|audio|final|master|v\d+)[^)]*\)\s*$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s && s === s.toUpperCase() && /[A-Z]/.test(s)) s = s.toLowerCase().replace(/(^|\s|[-(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  return s || 'Untitled';
}
const normTitle = (t) => cleanTitle(t).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const slug = (t) => cleanTitle(t).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'song';
const safeName = (t) => cleanTitle(t).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[.\s]+$/, '').slice(0, 80) || 'Untitled';

// ---------- look ----------
function chooseTheme(title, words, tempo, energy) {
  return pickTheme(title, '', tempo) || pickTheme(title, words, tempo) || JSON.parse(JSON.stringify(THEMES[tempo >= 125 ? 'pop' : tempo >= 100 ? 'dusk' : 'gentle']));
}
function pickTheme(title, words, tempo) {
  const t = (title + ' ' + (words || '')).toLowerCase(); const has = (re) => re.test(t);
  let k;
  if (has(/\b(midnight|stars?|moon|night sky|galaxy|space)\b/)) k = 'night';
  else if (has(/\b(sea|ocean|waves?|tide|shore|harbou?r)\b/)) k = 'sea';
  else if (has(/\b(island|beach|summer|sunshine|tropical|palm)\b/)) k = 'sunny';
  else if (has(/\b(road|highway|truck|backroads?|tailgate|country|dirt)\b/)) k = 'road';
  else if (has(/\b(fire|flames?|burn(ing)?|fiamme)\b/)) k = 'fire';
  else if (has(/\b(dance|party|club|all night|tonight)\b/)) k = 'party';
  else if (has(/\b(father|mother|son|daughter|home|roots|family)\b/)) k = 'earth';
  else if (has(/\b(dog|garden|forest|trees?|spring|meadow)\b/)) k = 'nature';
  else if (has(/\b(love|heart|kiss|baby|darling)\b/)) k = 'warm';
  else if (has(/\b(young|reckless|forever|remember)\b/)) k = 'anthem';
  else return null;
  return JSON.parse(JSON.stringify(THEMES[k] || THEMES.calm));
}

// ---------- speech model (free, open, downloaded once from Hugging Face) ----------
const modelRoot = () => path.join(USERDATA, 'models');
const modelDir = () => path.join(modelRoot(), ...MODEL.split('/'));
function modelReady() {
  return MODEL_FILES.every(([f, size]) => { try { const st = fs.statSync(path.join(modelDir(), f)); return size ? st.size === size : st.size > 0; } catch { return false; } });
}
async function ensureModel(onProgress) {
  if (modelReady()) return true;
  const total = MODEL_FILES.reduce((a, [, s]) => a + (s || 2e6), 0); let done = 0;
  for (const [f, size] of MODEL_FILES) {
    const dest = path.join(modelDir(), f);
    try { if (fs.statSync(dest).size === size || (!size && fs.statSync(dest).size > 0)) { done += size || 2e6; continue; } } catch { }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let netFetch = fetch; try { const { net } = require('electron'); if (net && net.fetch) netFetch = net.fetch.bind(net); } catch { }   // Chromium network stack: respects the PC's proxy settings
    const res = await netFetch(`https://huggingface.co/${MODEL}/resolve/main/${f}`, { redirect: 'follow' });
    if (!res.ok) throw new Error(`model download failed (${res.status}) for ${f}`);
    const out = fs.createWriteStream(dest + '.part'); const reader = res.body.getReader(); let got = 0;
    for (; ;) {
      const { done: end, value } = await reader.read(); if (end) break;
      got += value.length; if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
      onProgress && onProgress(Math.min(0.999, (done + got) / total));
    }
    await new Promise((r, j) => out.end((e) => e ? j(e) : r()));
    if (size && got !== size) { fs.rmSync(dest + '.part', { force: true }); throw new Error(`model file ${f} was incomplete`); }
    if (!size) JSON.parse(fs.readFileSync(dest + '.part', 'utf8'));
    fs.renameSync(dest + '.part', dest); done += size || 2e6;
  }
  return modelReady();
}

// ---------- video ----------
function encodeVideo({ out, audio, start, dur, fps, short, W, H }, draw) {
  return new Promise(async (resolve, reject) => {
    const tmp = out.replace(/\.mp4$/, '.part.mp4'); const stream = 'v' + Date.now() + Math.random().toString(36).slice(2, 6);
    const af = short ? ['-af', `afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, dur - 0.8).toFixed(2)}:d=0.8`] : ['-af', `afade=t=out:st=${Math.max(0, dur - 2.5).toFixed(2)}:d=2.5`];
    const args = ['-hide_banner', '-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-framerate', String(fps), '-i', '-',
      '-ss', start.toFixed(3), '-t', dur.toFixed(3), '-i', audio, '-map', '0:v', '-map', '1:a', ...af,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', String(fps), '-c:a', 'aac', '-b:a', '256k', '-shortest', '-movflags', '+faststart', tmp];
    const p = spawn(media.ffmpegPath(), args, { windowsHide: true }); let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 2e5) err = err.slice(-1e5); });
    p.stdin.on('error', () => { });
    const finished = new Promise((res) => p.on('close', res));
    worker.openStream(stream, p.stdin);
    try { await draw(stream); } catch (e) { worker.closeStream(stream); p.kill(); return reject(e); }
    worker.closeStream(stream); p.stdin.end();
    const code = await finished;
    if (code !== 0) { fs.rmSync(tmp, { force: true }); return reject(new Error('video encoding failed: ' + err.split('\n').filter(Boolean).slice(-2).join(' '))); }
    fs.renameSync(tmp, out); resolve(out);
  });
}

// ---------- text files ----------
const fmtT = (s, sep = ',') => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${x.toFixed(3).padStart(6, '0').replace('.', sep)}`; };
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function srt(lines) { return lines.filter((l) => l.display !== false).map((l, i) => `${i + 1}\n${fmtT(l.start)} --> ${fmtT(l.show_until || l.end)}\n${l.text}\n`).join('\n'); }
function lrc(lines, title, artist) { return `[ti:${title}]\n[ar:${artist}]\n[by:MusicPilot AI]\n` + lines.filter((l) => l.display !== false).map((l) => `[${String(Math.floor(l.start / 60)).padStart(2, '0')}:${(l.start % 60).toFixed(2).padStart(5, '0')}]${l.text}`).join('\n') + '\n'; }

function writeTexts(c) {
  const { dir, title, artist, doc, hooks, su, duration, tempo, master, loud, lyricsText } = c;
  const lyr = doc.lines.length ? doc.lines.map((l) => l.text).join('\n') : '';
  const tag = '#' + title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const hashtags = [tag, '#' + artist.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), '#newmusic', '#lyricvideo', '#originalsong'].join(' ');
  const aiLine = su.isSuno ? 'Made with AI-assisted music tools (Suno). Visuals are original.' : su.isAI ? `Made with AI music tools (${su.tool}). Visuals are original.` : 'Visuals are original.';
  const isAI = !!(su.isSuno || su.isAI);
  const lyrNote = doc.source === 'artist' ? '' : doc.source === 'transcribed' ? '\n(Lyrics transcribed automatically: check them in the Lyric Sync Editor before posting.)' : '';
  const soc = path.join(dir, 'social'); fs.mkdirSync(soc, { recursive: true });
  fs.writeFileSync(path.join(soc, 'youtube.txt'),
    `YOUTUBE — FULL LYRIC VIDEO\nVideo file: ../full_youtube_16x9.mp4\nThumbnail:  ../artwork/youtube_thumbnail_1280x720.jpg\nCaptions:   captions_youtube.srt (upload as subtitles)\n\nTITLE:\n${artist} – ${title} (Official Lyric Video)\n\nDESCRIPTION:\n🎵 ${title} by ${artist}${lyr ? '\nLyrics below 👇\n\n' + lyr : ''}\n\n${aiLine}\n${hashtags}${lyrNote}\n\nTAGS:\n${title}, ${artist}, ${title} lyrics, ${title} lyric video, lyric video, new music, original song\n\nSETTINGS: Category Music · Not made for kids${isAI ? ' · Altered/synthetic content: YES (AI-generated audio)' : ''}\n\nWritten automatically by MusicPilot. Edit anything you like before it's posted.\n`);
  for (const k of ['30s', '15s']) {
    const h = hooks[k]; const hookLine = (h.first_line || '').replace(/[,.;:!?]+$/, '');
    const caps = [hookLine || `${title} 🎵`, `New from ${artist}: ${title}`, `${title} 🔊 full lyric video on the channel`];
    fs.writeFileSync(path.join(soc, `shorts_tiktok_${k}.txt`),
      `YOUTUBE SHORTS + TIKTOK — ${k} clip\nVideo file: ../vertical_${k}_tiktok_shorts.mp4   (1080×1920)\nSection used: ${h.start.toFixed(1)}s – ${h.end.toFixed(1)}s${h.first_line ? `  (starts on: "${h.first_line}")` : ''}\n\nCAPTION OPTIONS:\n${caps.map((x, i) => `  ${i + 1}. ${x}`).join('\n')}\n\nHASHTAGS:\n${hashtags} #shorts #fyp\n\nSHORTS TITLE: ${title} 🎵 ${tag} #shorts\n${isAI ? 'TIKTOK SETTING: switch on the "AI-generated content" label.\n' : ''}\nWritten automatically by MusicPilot. Edit anything you like before it's posted.\n`);
  }
  if (doc.lines.length) fs.writeFileSync(path.join(soc, 'captions_youtube.srt'), srt(doc.lines));
  const rel = path.join(dir, 'release'); fs.mkdirSync(rel, { recursive: true });
  if (lyricsText || doc.lines.length) fs.writeFileSync(path.join(rel, 'lyrics.txt'), (lyricsText ? lyricsText.trim() : lyr) + '\n');
  if (doc.lines.length) fs.writeFileSync(path.join(rel, 'lyrics_synced.lrc'), lrc(doc.lines, title, artist));
  const blockers = [
    su.isAI ? `RIGHTS: made on your own PC by MusicPilot with ${su.tool} on ${String(su.created || '').slice(0, 10)}. ACE-Step's code and model weights are MIT-licensed and its model card allows commercial use of the music. Check your distributor's AI rules before release.` :
    su.created ? `RIGHTS: made in Suno on ${su.created.slice(0, 10)}. Only songs made while you were on a paid plan (Pro/Premier) can be released commercially.` : 'RIGHTS: this file has no Suno creation date. Confirm you hold commercial rights (made on a paid Suno plan) before release.',
    'CREDITS: enter your legal name as songwriter on the Spotify Release page (MusicPilot does not invent credits).',
    doc.source === 'artist' ? 'LYRICS: your own lyrics from the file, timed automatically. Watch the video once to check the timing.' : doc.source === 'transcribed' ? 'LYRICS: transcribed from the audio. Proof-read them in the Lyric Sync Editor before submitting.' : 'LYRICS: none found. Add them in the Lyric Sync Editor if the song has vocals.',
    'REVIEW: not reviewed yet. Ask Claude for an A&R review, or approve it yourself on the Spotify Release page.',
  ];
  const md = {
    release_type: 'Single', title, version: '', primary_artist: artist, featured_artists: [], songwriters: '[REQUIRED — your legal name]', composers: '[REQUIRED — your legal name]',
    producer: '', label: '', genre_primary: '', language: doc.language || '', explicit: false, duration: mmss(duration), bpm: tempo, key: '',
    isrc: '[assigned free by distributor]', upc: '[assigned free by distributor]', suggested_release_date: 'AUTOPILOT sets it once you approve the song', preview_start_seconds: hooks['30s'].start,
    ai_disclosure: su.isAI ? { ai_generated: true, tool: su.tool, made_by: 'MusicPilot AI on your PC (local, free)', seed: su.seed, created: su.created || null }
      : { ai_generated: !!su.isSuno, tool: su.isSuno ? 'Suno' : '', song_link: su.id ? `https://suno.com/song/${su.id}` : '[add link to the song in your Suno library]', created: su.created || null },
    audio_file: path.basename(master), artwork_file: 'cover_3000x3000.jpg', lyrics_file: 'lyrics.txt', synced_lyrics_file: 'lyrics_synced.lrc',
    mastering: { processing: 'two-pass loudness normalisation', before: loud.before, after: loud.after },
    score: null, tier: 'New — awaiting review', blockers, status: 'Prepared — NOT uploaded', made_automatically: new Date().toISOString(),
  };
  writeJSON(path.join(rel, 'metadata.json'), md);
  fs.writeFileSync(path.join(rel, 'RELEASE SHEET.txt'),
    `RELEASE SHEET — ${title}\n${'='.repeat(60)}\nStatus: PREPARED AUTOMATICALLY, NOT UPLOADED. Nothing has been sent anywhere.\n\nBEFORE YOU UPLOAD (blockers):\n${blockers.map((b) => '  [ ] ' + b).join('\n')}\n\nUPLOAD FILES (this folder):\n  Audio:   ${path.basename(master)}  (44.1 kHz / 16-bit FLAC, ${loud.after.lufs.toFixed(1)} LUFS, ${loud.after.tp.toFixed(1)} dBTP)\n  Artwork: ../artwork/cover_3000x3000.jpg  (3000×3000 JPG, original artwork)\n${doc.lines.length ? '  Lyrics:  lyrics.txt  |  Synced: lyrics_synced.lrc\n' : ''}\nMETADATA:\n${Object.entries(md).filter(([k]) => !['blockers', 'mastering', 'ai_disclosure'].includes(k)).map(([k, v]) => `  ${k}: ${Array.isArray(v) ? JSON.stringify(v) : v}`).join('\n')}\n`);
}

// ---------- the job ----------
function setEntry(entry, patch) {
  Object.assign(entry, patch);
  const inbox = readJSON(inboxPath(), []); const i = inbox.findIndex((x) => x.path === entry.path);
  if (i >= 0) inbox[i] = { ...inbox[i], ...patch }; else inbox.push(entry);
  writeJSON(inboxPath(), inbox); onChange();
}

async function processEntry(entry) {
  let lastWrite = 0, lastStep = '';
  const step = (s, p = 0) => {
    current = { path: entry.path, title: entry.title, step: s, p };
    if (s !== lastStep || Date.now() - lastWrite > 15000) { lastStep = s; lastWrite = Date.now(); setEntry(entry, { status: 'processing', step: s, progress: +p.toFixed(2) }); }
  };
  step('Reading the song');
  if (!fs.existsSync(entry.path)) return setEntry(entry, { status: 'error', error: 'The file has moved or been deleted' });
  const report = readJSON(D('report.json'), []);
  const tags = await media.tags(entry.path).catch(() => ({})); const gen = entry.generated || null;
  const sun = !gen && entry.sunoInfo ? entry.sunoInfo : null;   // from the Suno page / Suno inbox (sidecar lyrics, title, style)
  const s = settings();
  const su = gen ? { isSuno: false, isAI: true, tool: gen.engine || 'ACE-Step 1.5', created: gen.created, seed: gen.seed, id: null }
    : sun ? (() => { const t = media.suno(tags); return { ...t, isSuno: true, created: sun.created || t.created, id: sun.id || t.id }; })() : media.suno(tags);
  const title = gen ? String(gen.songTitle).trim() : cleanTitle((sun && sun.title) || tags.title || path.basename(entry.path, path.extname(entry.path)));
  const dupe = report.find((r) => normTitle(r.title) === normTitle(title) || (r.device_path || '').toLowerCase() === entry.path.toLowerCase());
  if (dupe) return setEntry(entry, { status: 'duplicate', title, songId: dupe.id, note: `Already in your library as "${dupe.title}". If this is a better-quality version (e.g. WAV), ask Claude to re-master from it.` });
  // only make things automatically for songs that look like yours (Suno file, or your artist tag); anything else waits for a tap
  const mine = new Set(report.map((r) => (r.artist_tag || '').toLowerCase()).filter(Boolean));
  if (!entry.force && !su.isSuno && !mine.has((tags.artist || '').toLowerCase())) return setEntry(entry, { status: 'not_sure', title, note: 'This file does not look like one of your songs (no Suno tag and a different artist name), so nothing was made. Tap "Make videos" if it is yours.' });
  let id = slug(title); for (let k = 2; report.some((r) => r.id === id); k++) id = slug(title) + '-' + k;
  const songsDir = path.join(ROOT, 'Songs'); fs.mkdirSync(songsDir, { recursive: true });
  const nums = fs.readdirSync(songsDir).map((f) => parseInt(f, 10)).filter((n) => !isNaN(n));
  const folderName = `${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0')} - ${safeName(title)}`;
  const dir = path.join(songsDir, folderName); fs.mkdirSync(path.join(dir, 'artwork'), { recursive: true });
  const artist = sun ? (s.artistName || 'wilbous') : (() => { const c = {}; for (const r of report) { const a = readJSON(D('meta', r.id + '.json'), {}).artist; if (a) c[a] = (c[a] || 0) + 1; } return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || (tags.artist || '').replace(/\.tv$/i, '') || 'Artist'; })();
  setEntry(entry, { title, songId: id, folder: dir });

  step('Measuring the audio', 0.05);
  const x = await analyse.decode(entry.path); const energy = analyse.energy1s(x); const tempo = analyse.tempo(x);
  const L = await media.loudness(entry.path); const loud = { lufs: +L.input_i, tp: +L.input_tp, lra: +L.input_lra };
  const tech = analyse.technical(x, loud); const duration = L.duration || x.length / analyse.SR;

  // lyrics
  const lyricsText = (gen ? gen.lyrics || '' : sun && (sun.lyrics || sun.instrumental) ? sun.lyrics || '' : (tags['lyrics-eng'] || tags.lyrics || tags.unsyncedlyrics || tags['lyrics-xxx'] || '')).trim();
  let doc, lyrNote = '';
  if (sun && sun.instrumental) doc = { source: 'none', coverage: 0, lines: [] };   // instrumental: nothing to transcribe
  if (!doc && s.autoLyrics !== false) {
    try {
      if (!modelReady()) { step('Downloading the free lyric-timing model (one time, about 250 MB)', 0.1); await ensureModel((p) => step('Downloading the free lyric-timing model (one time, about 250 MB)', 0.1 + p * 0.1)); }
      step('Timing the lyrics', 0.2);
      const pcm = path.join(USERDATA, 'tmp', id + '.f32'); fs.mkdirSync(path.dirname(pcm), { recursive: true });
      await media.run(['-y', '-v', 'error', '-i', entry.path, '-ac', '1', '-ar', '16000', '-f', 'f32le', pcm]);
      try {
        const res = await worker.run({ type: 'transcribe', pcm, modelRoot: modelRoot(), model: MODEL }, (p) => step('Timing the lyrics', 0.2 + p * 0.25));
        doc = lyricsText ? lyrics.alignKnown(lyricsText, res.chunks) : lyrics.fromTranscript(res.chunks);
        if (lyricsText && doc.coverage < 0.25) { doc = lyrics.spreadKnown(lyricsText, energy, duration); lyrNote = 'Lyric timing is rough (the vocals were hard to follow): fix it in the Lyric Sync Editor.'; }
      } finally { fs.rmSync(pcm, { force: true }); }
    } catch (e) { lyrNote = 'Automatic lyric timing was not available (' + e.message.slice(0, 120) + ').'; log(id, 'auto', 'lyric timing skipped', e.message); }
  }
  if (!doc) doc = lyricsText ? lyrics.spreadKnown(lyricsText, energy, duration) : { source: 'none', coverage: 0, lines: [] };
  writeJSON(D('lyrics', id + '.json'), { id, source: doc.source, language: doc.language || '', coverage: doc.coverage, auto: true, lines: doc.lines });
  writeJSON(D('analysis', id + '.json'), { energy_1s: energy, segments_s: [] });
  const hooks = analyse.hooks(energy, duration, doc.lines);
  const theme = chooseTheme(title, lyricsText || doc.lines.map((l) => l.text).join(' '), tempo, energy);
  const meta = { display_title: title, artist: gen ? gen.artist || artist : artist, artist_tag: tags.artist || '', theme, suno_created: gen ? null : su.created, suno_id: su.id, auto: true,
    ...(gen ? { generated: { by: gen.madeBy, engine: gen.engine, take: gen.take, seed: gen.seed, style: gen.style, instrumental: gen.instrumental, sidecar: gen.sidecar, settings: gen.settings, created: gen.created } } : {}),
    ...(sun ? { suno: { source: sun.source || 'inbox', style: sun.style || '', description: sun.description || '', instrumental: !!sun.instrumental, sidecars: sun.sidecars || [], original: entry.path, other_formats: sun.others || [] } } : {}) };
  writeJSON(D('meta', id + '.json'), meta);
  // Suno's own cover / video, if he downloaded them too: copied into the song folder (the inbox files are left alone)
  if (sun) for (const [src, name] of [[sun.cover, 'suno cover'], [sun.video, 'suno video']]) {
    if (!src || !fs.existsSync(src)) continue;
    const to = path.join(name.endsWith('cover') ? path.join(dir, 'artwork') : dir, name + path.extname(src).toLowerCase());
    try { if (!fs.existsSync(to)) fs.copyFileSync(src, to, fs.constants.COPYFILE_EXCL); } catch (e) { log(id, 'suno', 'copy skipped', e.message); }
  }

  step('Making the release master', 0.47);
  const master = path.join(dir, 'release', `${safeName(title)} - release master.flac`);
  const mres = await media.master(entry.path, master);
  await media.run(['-y', '-v', 'error', '-i', master, '-c:a', 'libmp3lame', '-b:a', '320k', path.join(dir, 'release', `${safeName(title)} - preview 320k.mp3`)]);

  step('Designing the artwork', 0.52);
  const art = await worker.run({ type: 'art', songId: id, theme, title, artist, items: [
    { name: 'cover_3000x3000.jpg', W: 3000, H: 3000 }, { name: 'youtube_thumbnail_1280x720.jpg', W: 1280, H: 720 },
    { name: 'promo_post_1080x1350.jpg', W: 1080, H: 1350 }, { name: 'promo_story_1080x1920.jpg', W: 1080, H: 1920 }] });
  for (const im of art.images) fs.writeFileSync(path.join(dir, 'artwork', im.name), Buffer.from(im.bytes));

  // one-click fix, done automatically: fixed WAV + MP3 copies with tags and cover (the original file is only read)
  let fixNote = '';
  if (s.autoFix !== false) {
    step('Fixing the song (loudness, silence, format, tags)', 0.53);
    try {
      const res = await require('./doctor').fix(entry.path, { outDir: path.join(dir, 'MusicPilot fixed'), title, artist: s.artistName || 'wilbous', coverPath: path.join(dir, 'artwork', 'cover_3000x3000.jpg') });
      writeJSON(D('doctor', id + '.json'), { ok: res.ok, skipped: !!res.skipped, lines: res.lines, needsYou: res.needsYou, worse: res.worse, files: res.files, fixed: res.fixed || new Date().toISOString(), auto: true });
      log(id, 'doctor', res.skipped ? 'nothing to fix' : res.ok ? 'fixed' : 'fix rejected', (res.lines || []).join(' | '));
      if (res.ok && !res.skipped) fixNote = 'Fixed WAV + MP3 copies are in the "MusicPilot fixed" folder (see the Song health card for before/after).';
    } catch (e) { log(id, 'doctor', 'fix failed', e.message); }
  }

  const energyN = (() => { const sr = [...energy].sort((a, b) => a - b); const lo = sr[Math.floor(sr.length * .05)], hi = sr[Math.floor(sr.length * .95)]; return energy.map((v) => Math.max(0, Math.min(1, (v - lo) / (hi - lo + 1e-9)))); })();
  const base = { id, theme, lines: doc.lines, title, artist, energy: energyN, tempo, fps: 30 };
  const vids = [
    ['Rendering the full lyric video', 'full_youtube_16x9.mp4', { mode: 'full', start: 0, dur: duration, W: 1920, H: 1080 }, 0.55, 0.3],
    ['Rendering the 30 s Short', 'vertical_30s_tiktok_shorts.mp4', { mode: 'short', start: hooks['30s'].start, dur: hooks['30s'].end - hooks['30s'].start, W: 1080, H: 1920 }, 0.85, 0.07],
    ['Rendering the 15 s Short', 'vertical_15s_tiktok_shorts.mp4', { mode: 'short', start: hooks['15s'].start, dur: hooks['15s'].end - hooks['15s'].start, W: 1080, H: 1920 }, 0.92, 0.05],
  ];
  for (const [label, file, o, p0, span] of entry.noVideos ? [] : vids) {   // noVideos: AUTOPILOT "make videos" is switched off
    step(label, p0);
    const opts = { ...base, ...o };
    await encodeVideo({ out: path.join(dir, file), audio: master, start: o.start, dur: o.dur, fps: 30, short: o.mode === 'short', W: o.W, H: o.H },
      (stream) => worker.run({ type: 'render', stream, opts }, (p) => step(label, p0 + p * span)));
  }

  step('Writing captions and the release sheet', 0.98);
  writeTexts({ dir, title, artist, doc, hooks, su, duration, tempo, master, loud: mres, lyricsText });

  const improvements = [];
  if (doc.source === 'transcribed') improvements.push('Proof-read the transcribed lyrics in the Lyric Sync Editor');
  if (doc.source === 'artist' || doc.source === 'artist-untimed') improvements.push('Watch the lyric video once to check the automatic lyric timing');
  if (lyrNote) improvements.push(lyrNote);
  if (fixNote) improvements.push(fixNote);
  if (entry.noVideos) improvements.push('Videos were not made because automatic videos are switched off in AUTOPILOT. Use "Re-make videos" in Video Studio when you want them.');
  if (sun && !lyricsText && !sun.instrumental) improvements.push(doc.source === 'transcribed' ? 'No lyrics came with this Suno song: the lyrics shown were transcribed from the vocals, so check them in the Lyric Sync Editor.' : 'No lyrics came with this Suno song: add them in the Lyric Sync Editor, or put a .txt with the lyrics next to the song in the Suno inbox.');
  if (loud.tp > -1) improvements.push(`Original peaks at ${loud.tp.toFixed(1)} dBTP: use the release master (already fixed to −1.0 dBTP)`);
  improvements.push('Ask Claude for a full A&R review to get a score, genre and release advice');
  const fresh = readJSON(D('report.json'), []);
  fresh.push({
    id, title, file_name: path.basename(entry.path), device_path: entry.path, duration: +duration.toFixed(1), artist_tag: tags.artist || '',
    lyrics_source: doc.source === 'artist' || doc.source === 'artist-untimed' ? 'artist' : doc.source === 'transcribed' ? 'transcribed' : '',
    language: doc.language || '', tempo, key: '', lufs: loud.lufs, true_peak: loud.tp, lra: loud.lra, score: null,
    ...tech, artistic: {}, artistic_total: null,
    verdict: sun ? `From Suno (${sun.source === 'suno-page' ? 'downloaded on the Suno page in MusicPilot' : sun.source === 'suno-browser' ? 'downloaded from Suno in your browser' : 'Suno inbox'}). Measured, fixed${entry.noVideos ? '' : ' and given a lyric video, Shorts,'} artwork and release pack automatically. Not reviewed yet.` : gen ? `Made by MusicPilot (${su.tool}, take ${gen.take}, seed ${gen.seed}). Lyric video, Shorts, artwork and release pack made automatically. Not reviewed yet.` : 'New song: lyric video, Shorts, artwork and release pack were made automatically. Not reviewed yet.',
    tier: 'New — awaiting review', genre: '', mood: '', audience: '', strengths: [], weaknesses: [], improvements,
    summary: `Imported automatically on ${new Date().toLocaleDateString('en-GB')} from ${path.basename(entry.path)}. Measured checks only; no A&R review yet.`,
    hooks, rank: fresh.length + 1, folder_name: folderName, auto: true, imported: new Date().toISOString(),
    ...(gen ? { generated: { engine: su.tool, take: gen.take, seed: gen.seed, style: gen.style, by: gen.madeBy } } : {}),
    ...(sun ? { suno: { source: sun.source || 'inbox', style: sun.style || '' } } : {}),
  });
  writeJSON(D('report.json'), fresh);
  setEntry(entry, { status: 'done', step: 'Done', progress: 1, done: new Date().toISOString(), lyricsSource: doc.source, note: lyrNote || undefined });
  onChange('library');
  log(id, 'auto', 'videos made', folderName);
  notify('New song ready', entry.noVideos ? `${title}: checked, fixed, artwork and release pack made. Nothing has been posted.` : `${title}: lyric video, two Shorts, artwork and release pack made. To upload them, open AUTOPILOT and press "Approve & post now".`);
}

// Re-make the three videos (and caption files) for a song already in the library, e.g. after fixing its lyrics.
// The previous videos are kept as "(previous)" copies.
async function remakeSong(songId) {
  const report = readJSON(D('report.json'), []); const r = report.find((x) => x.id === songId); if (!r) throw new Error('Song not found');
  const songsDir = path.join(ROOT, 'Songs'); const folders = fs.existsSync(songsDir) ? fs.readdirSync(songsDir) : [];
  const fname = r.folder_name && folders.includes(r.folder_name) ? r.folder_name : folders.find((f) => f.replace(/^\d+\s*-\s*/, '') === r.title);
  if (!fname) throw new Error('Song folder not found');
  const dir = path.join(songsDir, fname); const rel = path.join(dir, 'release');
  const masterF = fs.existsSync(rel) ? fs.readdirSync(rel).find((f) => /release master\.(flac|wav)$/i.test(f)) : null;
  const audio = masterF ? path.join(rel, masterF) : r.device_path; if (!audio || !fs.existsSync(audio)) throw new Error('No audio found for this song');
  const meta = readJSON(D('meta', songId + '.json'), {}); const doc = readJSON(D('lyrics', songId + '.json'), { lines: [] }); const an = readJSON(D('analysis', songId + '.json'), {});
  const energy = an.energy_1s || []; const sr = [...energy].sort((a, b) => a - b); const lo = sr[Math.floor(sr.length * .05)], hi = sr[Math.floor(sr.length * .95)];
  const energyN = energy.map((v) => Math.max(0, Math.min(1, (v - lo) / (hi - lo + 1e-9))));
  const duration = +r.duration; const hooks = r.hooks;
  const label = { path: 'remake:' + songId, title: r.title };
  const base = { id: songId, theme: meta.theme, lines: doc.lines || [], title: meta.display_title || r.title, artist: meta.artist || '', energy: energyN, tempo: +r.tempo || 100, fps: 30 };
  const vids = [['Re-making the full lyric video', 'full_youtube_16x9.mp4', { mode: 'full', start: 0, dur: duration, W: 1920, H: 1080 }, 0, 0.75],
    ['Re-making the 30 s Short', 'vertical_30s_tiktok_shorts.mp4', { mode: 'short', start: hooks['30s'].start, dur: hooks['30s'].end - hooks['30s'].start, W: 1080, H: 1920 }, 0.75, 0.15],
    ['Re-making the 15 s Short', 'vertical_15s_tiktok_shorts.mp4', { mode: 'short', start: hooks['15s'].start, dur: hooks['15s'].end - hooks['15s'].start, W: 1080, H: 1920 }, 0.9, 0.1]];
  for (const [lab, file, o, p0, span] of vids) {
    current = { ...label, step: lab, p: p0 }; onChange();
    const out = path.join(dir, file), tmp = out.replace(/\.mp4$/, '.new.mp4');
    await encodeVideo({ out: tmp, audio, start: o.start, dur: o.dur, fps: 30, short: o.mode === 'short', W: o.W, H: o.H },
      (stream) => worker.run({ type: 'render', stream, opts: { ...base, ...o } }, (p) => { current = { ...label, step: lab, p: p0 + p * span }; }));
    if (fs.existsSync(out)) { const prev = out.replace(/\.mp4$/, ' (previous).mp4'); fs.rmSync(prev, { force: true }); fs.renameSync(out, prev); }
    fs.renameSync(tmp, out);
  }
  if (doc.lines && doc.lines.length) {
    fs.mkdirSync(path.join(dir, 'social'), { recursive: true }); fs.writeFileSync(path.join(dir, 'social', 'captions_youtube.srt'), srt(doc.lines));
    fs.mkdirSync(rel, { recursive: true }); fs.writeFileSync(path.join(rel, 'lyrics_synced.lrc'), lrc(doc.lines, base.title, base.artist));
  }
  log(songId, 'auto', 'videos re-made', 'after lyric changes');
  notify('Videos re-made', `${r.title}: new lyric video and Shorts saved. The old ones are kept as "(previous)".`);
  onChange('library');
}
function remake(songId) { if (!queue.some((q) => q.remake === songId)) queue.push({ remake: songId, title: songId, path: 'remake:' + songId }); pump(); return true; }

async function pump() {
  if (running) return; running = true;
  try {
    while (queue.length) {
      const entry = queue.shift();
      if (entry.remake) { try { await remakeSong(entry.remake); } catch (e) { log(entry.remake, 'auto', 're-make failed', e.message); notify('Could not re-make the videos', e.message.slice(0, 120)); } current = null; onChange(); continue; }
      try { await processEntry(entry); } catch (e) { setEntry(entry, { status: 'error', error: String(e.message || e).slice(0, 300) }); log(entry.songId || entry.title, 'auto', 'failed', e.message); }
      current = null; onChange();
    }
  } finally { running = false; current = null; if (worker && worker.close) worker.close(); }
}

// add every inbox entry that still needs making (also resumes anything interrupted by a restart)
function enqueuePending() {
  if (!ROOT) return 0;
  const inbox = readJSON(inboxPath(), []); let n = 0;
  for (const e of inbox) if (['needs_review', 'processing', 'queued'].includes(e.status) && !queue.some((q) => q.path === e.path) && !(current && current.path === e.path)) {
    if (e.status === 'processing' && current) continue;
    e.status = 'queued'; queue.push(e); n++;
  }
  if (n) { writeJSON(inboxPath(), inbox.map((e) => queue.some((q) => q.path === e.path) ? { ...e, status: 'queued' } : e)); onChange(); pump(); }
  return n;
}
// A take from "Make a song": straight into the import queue (it is his song, so no "does this look like yours?" check).
function importGenerated(file, gen) {
  if (!ROOT) return false;
  const inbox = readJSON(inboxPath(), []);
  if (inbox.some((x) => x.path.toLowerCase() === file.toLowerCase())) return false;
  const entry = { path: file, found: new Date().toISOString(), status: 'needs_review', title: gen.songTitle, force: true, generated: gen, format: 'FLAC', next: 'MusicPilot is checking it, fixing it and making its lyric video, Shorts, artwork and release pack.' };
  inbox.push(entry); writeJSON(inboxPath(), inbox); log(gen.songTitle, 'songmaker', 'sent to the library', file); onChange();
  return enqueuePending() > 0;
}
// A song from Suno (downloaded on the Suno page, or put in the Suno inbox): straight into the import queue. It is his
// song, so no "does this look like yours?" check. The inbox file is only read. Returns false when there is no library yet.
function importSuno(file, info = {}) {
  if (!ROOT) return false;
  const inbox = readJSON(inboxPath(), []);
  if (inbox.some((x) => x.path.toLowerCase() === file.toLowerCase())) return { queued: false, already: true };
  const s = settings();
  const sunoInfo = { source: info.source || 'inbox', title: info.title, lyrics: info.lyrics, style: info.style, description: info.description, instrumental: !!info.instrumental, created: info.created, id: info.id, cover: info.cover, video: info.video, sidecars: info.sidecars, others: info.others || [] };
  const entry = { path: file, found: new Date().toISOString(), status: 'needs_review', title: cleanTitle(info.title || path.basename(file, path.extname(file))), force: true, sunoInfo, noVideos: s.autoVideos === false,
    format: path.extname(file).slice(1).toUpperCase(), lyrics: info.lyrics || '', next: s.autoVideos === false ? 'MusicPilot is checking and fixing it (automatic videos are off).' : 'MusicPilot is checking it, fixing it and making its lyric video, Shorts, artwork and release pack.' };
  inbox.push(entry); writeJSON(inboxPath(), inbox); log(entry.title, 'suno', 'sent to the library', file); onChange();
  return { queued: enqueuePending() > 0, already: false };
}
function retry(p) { const inbox = readJSON(inboxPath(), []); const e = inbox.find((x) => x.path === p); if (!e) return false; e.status = 'needs_review'; e.force = true; delete e.error; delete e.note; writeJSON(inboxPath(), inbox); return enqueuePending() > 0; }
function status() { return { running, current, queued: queue.map((q) => q.title || path.basename(q.path)), modelReady: ROOT ? modelReady() : false }; }

module.exports = { init, enqueuePending, importGenerated, importSuno, retry, remake, status, ensureModel, modelReady, _t: { cleanTitle, slug, safeName, chooseTheme, processEntry, writeTexts, srt, lrc } };
