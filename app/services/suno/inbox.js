// Suno inbox watcher: Music\MusicPilot\Suno inbox.
// Any song file that lands there (downloaded on the Suno page, or saved by anything else) is imported once, after it has
// finished being written (its size stays the same for a few seconds). The files in the inbox are only read, never
// changed, moved or deleted. A .txt or .json with the same name next to the song gives its lyrics, title and style;
// lyrics are never made up. If the same song arrives as WAV and MP3 together, the WAV is imported.
const fs = require('fs');
const path = require('path');
const { AUDIO_EXT, IMAGE_EXT, VIDEO_EXT } = require('./catcher');

const TEMP = /\.(crdownload|part|partial|download|tmp|temp)$|^~\$|^\.|^Unconfirmed \d+/i;
const RANK = ['.wav', '.flac', '.aiff', '.aif', '.m4a', '.mp3', '.ogg', '.opus', '.aac'];
const keyOf = (f) => path.basename(f, path.extname(f)).toLowerCase().replace(/\s\(\d+\)$/, '').replace(/[^\p{L}\p{N}]+/gu, '');

// ---------- sidecars ----------
const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] != null && String(o[k]).trim() !== '') return o[k]; return undefined; };
function fromJson(j) {
  if (Array.isArray(j)) j = j[0] || {};
  if (j && typeof j.metadata === 'object' && j.metadata) j = { ...j.metadata, ...j };
  const out = {};
  const title = pick(j, 'title', 'song_title', 'songTitle', 'name'); if (title) out.title = String(title).trim();
  const lyr = pick(j, 'lyrics', 'lyric', 'song_lyrics'); if (lyr != null) out.lyrics = String(lyr).replace(/\r\n/g, '\n').trim();
  const style = pick(j, 'style', 'styles', 'tags', 'style_prompt', 'stylePrompt', 'genre'); if (style) out.style = Array.isArray(style) ? style.join(', ') : String(style).trim();
  const created = pick(j, 'created', 'created_at', 'createdAt'); if (created && !isNaN(Date.parse(created))) out.created = new Date(created).toISOString();
  const id = pick(j, 'suno_id', 'clip_id', 'id'); if (id && /^[0-9a-f-]{20,}$/i.test(String(id))) out.id = String(id);
  const desc = pick(j, 'description', 'gpt_description_prompt', 'prompt'); if (desc && out.lyrics == null) out.description = String(desc).trim();   // a prompt is not lyrics
  if (j.instrumental === true || j.make_instrumental === true) { out.instrumental = true; out.lyrics = ''; }
  return out;
}
// plain lyrics, or sections such as "Title: …", "Style: …", "Lyrics:" followed by the lyrics
function fromText(t) {
  t = String(t || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const head = /^(title|song title|style|styles|style of music|genre|created|lyrics)\s*:\s*(.*)$/i;
  if (!t.split('\n').some((l) => head.test(l.trim()))) { const lyr = t.trim(); return lyr ? { lyrics: lyr } : {}; }
  const out = {}; let inLyrics = false; const lyr = [];
  for (const raw of t.split('\n')) {
    const m = inLyrics ? null : raw.trim().match(head);
    if (m) {
      const k = m[1].toLowerCase(), v = m[2].trim();
      if (k === 'lyrics') { inLyrics = true; if (v) lyr.push(v); }
      else if (k.includes('title')) out.title = v; else if (k === 'created') { if (!isNaN(Date.parse(v))) out.created = new Date(v).toISOString(); } else out.style = v;
    } else if (inLyrics) lyr.push(raw);
  }
  if (inLyrics) out.lyrics = lyr.join('\n').trim();
  return out;
}
function readSidecars(audioFile, siblings) {
  const base = path.basename(audioFile, path.extname(audioFile)).toLowerCase();
  const k = keyOf(audioFile);
  const same = (ext) => siblings.find((f) => path.extname(f).toLowerCase() === ext && path.basename(f, ext).toLowerCase() === base)
    || siblings.find((f) => path.extname(f).toLowerCase() === ext && keyOf(f) === k);
  const info = {}; const used = [];
  const j = same('.json');
  if (j) { try { Object.assign(info, fromJson(JSON.parse(fs.readFileSync(j, 'utf8').replace(/^\uFEFF/, '')))); used.push(j); } catch { } }
  const t = same('.txt');
  if (t) { try { const x = fromText(fs.readFileSync(t, 'utf8')); for (const [kk, v] of Object.entries(x)) if (info[kk] == null || (kk === 'lyrics' && info[kk] === '' && !info.instrumental)) info[kk] = v; used.push(t); } catch { } }
  const cover = siblings.find((f) => IMAGE_EXT.includes(path.extname(f).toLowerCase()) && keyOf(f) === k);
  const video = siblings.find((f) => VIDEO_EXT.includes(path.extname(f).toLowerCase()) && keyOf(f) === k);
  if (cover) info.cover = cover; if (video) info.video = video;
  if (used.length) info.sidecars = used;
  return info;
}

// ---------- watcher ----------
function createInboxWatcher({ dir, statePath, onSong, isPending = () => false, accept = () => true, stableMs = 4000, pollMs = 2000, groupGraceMs = 6000, minBytes = 1024, now = () => Date.now(), log = () => { } }) {
  const seen = new Map();   // lower path -> { size, mtime, since, first }
  let state = { done: {} }; try { state = { done: {}, ...JSON.parse(fs.readFileSync(statePath, 'utf8')) }; } catch { }
  const save = () => { try { fs.mkdirSync(path.dirname(statePath), { recursive: true }); fs.writeFileSync(statePath + '.tmp', JSON.stringify(state, null, 1)); fs.renameSync(statePath + '.tmp', statePath); } catch (e) { log('suno', 'inbox state not saved', e.message); } };
  let timer = null, fsw = null, busy = false, again = false, kickT = null;

  function list() {
    try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !TEMP.test(e.name)).map((e) => path.join(dir, e.name)); } catch { return []; }
  }
  async function scan() {
    if (busy) { again = true; return []; }
    busy = true; const imported = [];
    try {
      const files = list(); const t = now();
      const audio = files.filter((f) => AUDIO_EXT.includes(path.extname(f).toLowerCase()));
      for (const f of audio) {
        const lk = f.toLowerCase(); if (state.done[lk]) continue;
        let st; try { st = fs.statSync(f); } catch { seen.delete(lk); continue; }
        if (!accept(f, st)) { seen.delete(lk); continue; }
        const prev = seen.get(lk);
        if (!prev || prev.size !== st.size || prev.mtime !== st.mtimeMs) seen.set(lk, { size: st.size, mtime: st.mtimeMs, since: t, first: prev ? prev.first : t });
      }
      for (const lk of [...seen.keys()]) if (!audio.some((f) => f.toLowerCase() === lk)) seen.delete(lk);
      const ready = (f) => { const s = seen.get(f.toLowerCase()); return s && s.size >= minBytes && t - s.since >= stableMs && !isPending(f) && canOpen(f); };
      const groups = new Map();
      for (const f of audio) { if (state.done[f.toLowerCase()] || !seen.has(f.toLowerCase())) continue; const k = keyOf(f); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
      for (const [, members] of groups) {
        if (!members.every(ready)) continue;
        const first = Math.max(...members.map((f) => seen.get(f.toLowerCase()).first));
        if (t - first < Math.max(groupGraceMs, stableMs)) continue;   // give a WAV twin a moment to arrive
        members.sort((a, b) => rank(a) - rank(b));
        const best = members[0], others = members.slice(1);
        const info = { file: best, others, ...readSidecars(best, files) };
        let res; try { res = await onSong(info); } catch (e) { log('suno', 'inbox import failed', `${path.basename(best)}: ${e.message}`); res = false; }
        if (res === false) continue;   // e.g. no library yet: try again later
        const at = new Date(t).toISOString();
        state.done[best.toLowerCase()] = { at, as: 'imported' };
        for (const o of others) state.done[o.toLowerCase()] = { at, as: 'other format of ' + path.basename(best) };
        save(); imported.push(info);
        log('suno', 'inbox song picked up', path.basename(best) + (others.length ? ` (also: ${others.map((o) => path.basename(o)).join(', ')})` : ''));
      }
    } finally { busy = false; }
    if (again) { again = false; setTimeout(() => scan().catch(() => { }), 50); }
    return imported;
  }
  function kick() { clearTimeout(kickT); kickT = setTimeout(() => scan().catch(() => { }), 300); }
  return {
    scan, kick, dir,
    start() {
      fs.mkdirSync(dir, { recursive: true });
      timer = setInterval(() => scan().catch(() => { }), pollMs);
      try { fsw = fs.watch(dir, () => kick()); fsw.on('error', () => { }); } catch { }
      kick(); return this;
    },
    stop() { clearInterval(timer); clearTimeout(kickT); try { fsw && fsw.close(); } catch { } },
    isDone: (f) => !!state.done[String(f).toLowerCase()],
  };
}
function rank(f) { const i = RANK.indexOf(path.extname(f).toLowerCase()); return i < 0 ? 99 : i; }
function canOpen(f) { try { const fd = fs.openSync(f, 'r'); fs.closeSync(fd); return true; } catch { return false; } }

module.exports = { createInboxWatcher, readSidecars, fromJson, fromText, keyOf };
