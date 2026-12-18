// MusicPilot for Android: pick songs, check them, fix them on the phone, save fixed copies to Documents/MusicPilot fixed.
import * as E from './engine.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { } } };
const Cap = window.Capacitor;
const native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const Filesystem = native ? Cap.registerPlugin('Filesystem') : null;
const Share = native ? Cap.registerPlugin('Share') : null;
const OUT_FOLDER = 'MusicPilot fixed';

const songs = [];   // { id, file (File), path, state, check, result, saved, progress, open }
let busy = false;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t.h); t.h = setTimeout(() => t.classList.remove('on'), 2400); }

$('#artist').value = store.get('artist', 'wilbous');
$('#artist').onchange = (e) => { store.set('artist', e.target.value.trim() || 'wilbous'); toast('Artist name saved'); };
$('#ver').textContent = 'MusicPilot for Android 1.3.0 · runs on your phone · £0';
const artist = () => (store.get('artist', 'wilbous') || 'wilbous').trim();

$('#pick').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) {
    if (songs.some((s) => s.file.name === f.name && s.file.size === f.size)) continue;
    songs.push({ id: 's' + Math.random().toString(36).slice(2), file: f, state: 'new', open: false });
  }
  draw();
  for (const s of songs.filter((x) => x.state === 'new')) await checkSong(s);
};

// ---------- work ----------
async function ensurePath(s) { if (!s.path) { s.state = 'loading'; draw(); s.path = await E.addFile(s.file); } return s.path; }
async function checkSong(s) {
  if (busy) return; busy = true;
  try {
    s.state = 'checking'; draw();
    await ensurePath(s);
    s.check = await E.doctor().check(s.path, { artist: artist() });
    s.state = 'checked';
  } catch (e) { s.state = 'error'; s.error = e.message; }
  finally { busy = false; draw(); }
}
async function fixSong(s) {
  if (busy) return; busy = true;
  try {
    s.state = 'fixing'; s.open = true; draw();
    const timer = setInterval(() => { s.progress = Math.min(0.95, (s.progress || 0) + 0.02); drawOne(s); }, 1000); s.progress = 0.05;
    let r;
    try { await ensurePath(s); r = await E.doctor().fix(s.path, { artist: artist(), outDir: '/out/' + s.id }); }
    finally { clearInterval(timer); }
    s.result = r; s.check = r.before || s.check;
    if (r.ok && !r.skipped) { s.state = 'saving'; draw(); s.saved = await saveOutputs(r); }
    s.state = r.ok ? (r.skipped ? 'fine' : 'fixed') : 'rejected';
  } catch (e) { s.state = 'error'; s.error = e.message; }
  finally { busy = false; s.progress = 1; draw(); }
}
$('#fixAll').onclick = async () => {
  const todo = songs.filter((s) => !['fixed', 'fine'].includes(s.state));
  if (!todo.length) return toast('Everything is already fixed');
  let fixed = 0, fine = 0, bad = 0;
  for (const s of todo) { await fixSong(s); if (s.state === 'fixed') fixed++; else if (s.state === 'fine') fine++; else bad++; }
  toast(`Done: ${fixed} fixed, ${fine} already fine${bad ? `, ${bad} not fixed` : ''}`);
};

// ---------- saving: Documents/MusicPilot fixed on the phone (or downloads in a browser) ----------
function b64(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
async function saveOne(fsPath, name) {
  const data = await E.readFile(fsPath);
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (!native) {   // browser preview: offer a download
    const url = URL.createObjectURL(new Blob([bytes])); return { name, url };
  }
  const path = `${OUT_FOLDER}/${name}`;
  const CH = 3 * 1024 * 1024;   // write in 3 MB pieces: big WAVs don't fit through the bridge in one go
  for (let i = 0; i < bytes.length || i === 0; i += CH) {
    const opts = { path, data: b64(bytes.subarray(i, i + CH)), directory: 'DOCUMENTS' };
    if (i === 0) await Filesystem.writeFile({ ...opts, recursive: true }); else await Filesystem.appendFile(opts);
    if (bytes.length === 0) break;
  }
  const { uri } = await Filesystem.getUri({ path, directory: 'DOCUMENTS' });
  return { name, uri };
}
async function uniqueName(name) {
  if (!native) return name;
  let n = name, k = 2;
  for (;;) {
    try { await Filesystem.stat({ path: `${OUT_FOLDER}/${n}`, directory: 'DOCUMENTS' }); } catch { return n; }   // doesn't exist yet: free
    n = name.replace(/(\.[^.]+)$/, ` ${k++}$1`);
  }
}
let asked = false;
async function saveOutputs(r) {
  const out = [];
  if (native && !asked) { asked = true; try { await Filesystem.requestPermissions(); } catch { } }   // only Android 10 and older ask
  // keep the same base name for the WAV, MP3, cover and report, never overwriting anything already saved
  const wavName = await uniqueName(r.files.wav.split('/').pop());
  const suffix = wavName.match(/\(fixed\)( \d+)?\.wav$/)?.[1] || '';
  const rename = (p) => { const b = p.split('/').pop(); return suffix ? b.replace('(fixed)', `(fixed)${suffix}`).replace('cover 3000x3000', `cover 3000x3000${suffix}`) : b; };
  for (const p of [r.files.wav, r.files.mp3, r.files.cover, r.files.report].filter(Boolean)) out.push({ ...(await saveOne(p, p === r.files.wav ? wavName : rename(p))), kind: p.split('.').pop() });
  for (const p of [r.files.wav, r.files.mp3, r.files.cover, r.files.report, r.files.report && r.files.report.replace(/\.txt$/, '.json')].filter(Boolean)) await E.removeFile(p);
  return out;
}

// ---------- drawing ----------
const STATE = {
  new: ['waiting', 'dim'], loading: ['opening…', 'dim'], checking: ['checking…', 'dim'], fixing: ['fixing…', 'warn'], saving: ['saving…', 'warn'],
  fine: ['✓ nothing to fix', 'ok'], fixed: ['✓ fixed', 'ok'], rejected: ['not fixed', 'bad'], error: ['problem', 'bad'],
};
function issuesHtml(c) {
  const items = c.issues;
  if (!items.length) return '<p style="color:var(--ok);margin:10px 0 0">✓ Every check passed.</p>';
  return `<ul class="iss">${items.map((i) => {
    const [col, lab] = i.auto ? ['var(--warn)', 'Fix it does this'] : i.info ? ['var(--info)', 'FYI'] : ['var(--mute)', 'Up to you'];
    return `<li><b>${esc(i.text)}</b><span class="tag" style="color:${col}">${lab}</span>${i.detail ? `<small>${esc(i.detail)}</small>` : ''}</li>`;
  }).join('')}</ul>`;
}
function resultHtml(s) {
  const r = s.result; if (!r) return '';
  if (r.skipped) return '<div class="res"><b style="color:var(--ok)">Nothing to fix.</b> No new files were made.</div>';
  if (!r.ok) return `<div class="res"><b style="color:var(--bad)">Not fixed.</b> ${esc(r.lines[0])}</div>`;
  return `<div class="res"><h3>Before → after</h3><ul>${r.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
    ${r.needsYou.length ? `<h3>Still needs you</h3><ul>${r.needsYou.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
    ${s.saved ? `<h3>Saved</h3><p style="margin:0;font-size:14px">${native ? `Documents › ${OUT_FOLDER}` : 'Ready to download'}: ${s.saved.map((f) => native ? esc(f.name) : `<a download="${esc(f.name)}" href="${f.url}">${esc(f.name)}</a>`).join(' · ')}</p>
      <div class="acts">${native ? `<button class="btn sm" data-share="${s.id}">Share / send to PC</button>` : ''}<button class="btn sm" data-play="${s.id}">▶ Play fixed version</button></div>` : ''}</div>`;
}
function cardHtml(s) {
  const [lab, cls] = STATE[s.state] || [s.state, 'dim'];
  const c = s.check; const n = c ? c.fixable : 0;
  const status = s.state === 'checked' ? (n ? [`${n} to fix`, 'warn'] : ['✓ all good', 'ok']) : [lab, cls];
  const meta = c ? `${c.loudness.lufs.toFixed(1)} LUFS · peak ${c.loudness.tp.toFixed(1)} dBTP · ${esc(c.info.codec.toUpperCase())} ${(c.info.sampleRate / 1000).toFixed(1)} kHz` : `${(s.file.size / 1048576).toFixed(1)} MB`;
  const working = ['loading', 'checking', 'fixing', 'saving'].includes(s.state);
  return `<div class="song" id="${s.id}"><div class="hd"><div class="nm">${esc(s.file.name)}<div class="meta">${meta}</div></div><span class="st ${status[1]}">${status[0]}</span></div>
    ${s.state === 'fixing' || s.state === 'saving' ? `<div class="prog"><i style="width:${Math.round((s.progress || 0) * 100)}%"></i></div>` : ''}
    ${s.state === 'error' ? `<p style="color:var(--bad);font-size:14px;margin:8px 0 0">${esc(s.error)}</p>` : ''}
    <div class="acts">${!working && !['fixed', 'fine'].includes(s.state) ? `<button class="btn sm pri" data-fix="${s.id}">🩺 Fix it${n ? ` (${n})` : ''}</button>` : ''}
      ${c ? `<button class="btn sm" data-open="${s.id}">${s.open ? 'Hide details' : 'Details'}</button>` : ''}
      ${!working ? `<button class="btn sm" data-remove="${s.id}">Remove</button>` : ''}</div>
    ${s.open && c ? `<div>${s.result ? '' : issuesHtml(c)}${resultHtml(s)}</div>` : ''}</div>`;
}
function bind(root) {
  root.querySelectorAll('[data-fix]').forEach((b) => b.onclick = () => { if (busy) return toast('One at a time: wait for the current song'); fixSong(songs.find((x) => x.id === b.dataset.fix)); });
  root.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => { const s = songs.find((x) => x.id === b.dataset.open); s.open = !s.open; drawOne(s); });
  root.querySelectorAll('[data-remove]').forEach((b) => b.onclick = async () => { const i = songs.findIndex((x) => x.id === b.dataset.remove); if (i < 0 || busy) return; if (songs[i].path) await E.removeFile(songs[i].path); songs.splice(i, 1); draw(); });
  root.querySelectorAll('[data-share]').forEach((b) => b.onclick = async () => {
    const s = songs.find((x) => x.id === b.dataset.share);
    try { await Share.share({ title: s.result.before.tags.title, files: s.saved.filter((f) => f.kind !== 'txt').map((f) => f.uri) }); } catch (e) { if (!/cancel/i.test(e.message)) toast('Could not share: ' + e.message); }
  });
  root.querySelectorAll('[data-play]').forEach((b) => b.onclick = () => {
    const s = songs.find((x) => x.id === b.dataset.play); const f = s.saved.find((x) => x.kind === 'mp3'); const au = $('#fixAu');
    au.src = native ? Cap.convertFileSrc(f.uri) : f.url; au.play().catch((e) => toast('Could not play: ' + e.message));
  });
}
function drawOne(s) { const el = document.getElementById(s.id); if (!el) return draw(); el.outerHTML = cardHtml(s); bind(document.getElementById(s.id)); }
function draw() {
  $('#list').innerHTML = songs.length ? songs.map(cardHtml).join('') : '<div class="empty">Tap <b>Add songs</b> and pick songs from your phone (Downloads, Music, Suno…).</div>';
  bind($('#list'));
  const left = songs.filter((s) => !['fixed', 'fine'].includes(s.state)).length;
  $('#fixAll').disabled = !left || busy; $('#fixAll').textContent = busy ? 'Working…' : left ? `⚡ Fix all (${left})` : '✓ All done';
  $('#addBtn').style.opacity = busy ? .5 : 1;
}
draw();
E.load().catch((e) => toast('Could not start the audio engine: ' + e.message));
window.__mp = { songs };   // for automated tests
