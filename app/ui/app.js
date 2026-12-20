// MusicPilot AI — renderer UI
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const fmtMs = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const url = p => window.MPAudio.toURL(p);
const S = { lib: null, view: 'dashboard', song: null, playing: null, quick: [] };
const audio = $('#audio');

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2200); }
function tierClass(t) { return { 'Release-ready': 't-ready', 'Release after fixes': 't-fix', 'Needs work': 't-work', 'Not ready': 't-not', 'Personal keepsake': 't-keep', 'Quick scan': 't-work', 'New — awaiting review': 't-keep' }[t] || 't-work'; }
function scoreClass(s) { if (s == null) return 's-n'; return s >= 80 ? 's-a' : s >= 72 ? 's-b' : s >= 65 ? 's-c' : 's-d'; }
function song(id) { return S.lib.report.find(r => r.id === id); }
function filesOf(r, test) { return (r.files || []).filter(f => test(f.rel.replace(/\\/g, '/'))); }
function coverOf(r) {
  const f = filesOf(r, p => /artwork\/cover_/.test(p))[0]; if (f) return url(f.path);
  const th = r.meta.theme || { sky: ['#222', '#444', '#666'], lights: ['#fff'] }; const c = document.createElement('canvas'); c.width = c.height = 160;
  const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 0, 160); g.addColorStop(0, th.sky[0]); g.addColorStop(.55, th.sky[1]); g.addColorStop(1, th.sky[2]);
  x.fillStyle = g; x.fillRect(0, 0, 160, 160); x.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 9; i++) { const px = (i * 53) % 160, py = (i * 97) % 160, rr = 10 + (i * 7) % 26; const rg = x.createRadialGradient(px, py, 0, px, py, rr); rg.addColorStop(0, th.lights[i % th.lights.length] + '55'); rg.addColorStop(1, '#0000'); x.fillStyle = rg; x.fillRect(0, 0, 160, 160); }
  return c.toDataURL();
}
function masterOf(r) { return filesOf(r, p => /release\/.*\.(flac|wav)$/i.test(p))[0] || filesOf(r, p => /release\/.*\.mp3$/i.test(p))[0]; }
function videosOf(r) { return filesOf(r, p => /\.(mp4|webm)$/i.test(p)); }
function dataPath(...parts) { return [S.lib.root, 'data', ...parts].join(window.mp.sep); }
const pill = t => `<span class="pill ${tierClass(t)}">${esc(t)}</span>`;
const scoreBox = (s, big) => `<div class="score ${scoreClass(s)}" title="${s == null ? 'Not reviewed yet' : ''}" ${big ? 'style="width:74px;height:74px;font-size:28px;border-radius:18px"' : ''}>${s == null ? 'new' : s}</div>`;

/* ---------------- player ---------------- */
function play(r, from = null, src = null) {
  const want = src || $('#srcSel').value; let p = r.device_path;
  if (want === 'master') { const m = masterOf(r); if (m) p = m.path; else toast('No release master for this song — playing the original'); }
  if (!S.playing || S.playing.id !== r.id || audio.dataset.src !== p) {
    audio.src = url(p); audio.dataset.src = p; S.playing = r;
    $('#npTitle').textContent = r.title; $('#npArtist').textContent = (r.meta.artist || '') + (r.score != null ? ' · score ' + r.score : ' · new'); $('#npCover').src = coverOf(r);
  }
  if (from != null) audio.currentTime = from;
  audio.play().catch(e => toast('Could not play: ' + e.message));
}
function togglePlay() { if (!S.playing) { const r = S.song ? song(S.song) : S.lib.report[0]; if (r) play(r); return; } audio.paused ? audio.play() : audio.pause(); }
$('#playBtn').onclick = togglePlay;
audio.onplay = audio.onpause = () => { $('#playIcon').innerHTML = audio.paused ? '<path d="M8 5v14l11-7z"/>' : '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>'; };
audio.ontimeupdate = () => {
  $('#tCur').textContent = fmt(audio.currentTime); $('#tDur').textContent = fmt(audio.duration);
  $('#seekFill').style.width = (100 * audio.currentTime / (audio.duration || 1)) + '%';
  document.dispatchEvent(new CustomEvent('mp:time', { detail: audio.currentTime }));
};
$('#seek').onclick = e => { const b = e.currentTarget.getBoundingClientRect(); if (audio.duration) audio.currentTime = (e.clientX - b.left) / b.width * audio.duration; };
$('#srcSel').onchange = () => { if (S.playing) { const t = audio.currentTime, was = !audio.paused; audio.dataset.src = ''; play(S.playing, t); if (!was) audio.pause(); } };
document.addEventListener('keydown', e => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (S.view === 'lyrics' && S.tap) return;   // lyric editor handles keys in tap mode
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
});

/* ---------------- navigation ---------------- */
function go(view, id) {
  if (view !== 'suno' && window.mp.suno) window.mp.suno.hide();   // the Suno page keeps running (downloads carry on), just out of sight
  $('main').classList.toggle('suno-mode', view === 'suno');
  if (id) S.song = id; S.view = view; $$('nav a').forEach(a => a.classList.toggle('on', a.dataset.view === view)); S.tap = false; (VIEWS[view] || VIEWS.dashboard)(); $('main').scrollTop = 0; }
$$('nav a').forEach(a => a.onclick = () => go(a.dataset.view));
function songPicker(list, onPick, label = 'Song') {
  const cur = S.song && list.find(r => r.id === S.song) ? S.song : list[0]?.id; S.song = cur;
  return `<div class="row"><span class="muted small b">${label}</span><select id="songSel" style="min-width:300px">${list.map(r => `<option value="${r.id}" ${r.id === cur ? 'selected' : ''}>#${r.rank} · ${esc(r.title)} — ${r.score ?? 'new'}</option>`).join('')}</select></div>`;
}
function bindPicker(cb) { const s = $('#songSel'); if (s) s.onchange = () => { S.song = s.value; cb(); }; }

/* ---------------- views ---------------- */
const VIEWS = {};

VIEWS.dashboard = () => {
  const R = S.lib.report, fr = S.lib.finalReport || {};
  const vids = R.reduce((a, r) => a + videosOf(r).length, 0), rel = R.filter(r => filesOf(r, p => /release\/metadata\.json$/.test(p)).length).length;
  const ready = R.filter(r => r.tier === 'Release-ready').length, scored = R.filter(r => r.score != null), avg = Math.round(scored.reduce((a, r) => a + r.score, 0) / Math.max(1, scored.length));
  $('#view').innerHTML = `
  <h1>Good to see you 👋</h1><p class="sub">Your catalogue at a glance — ${R.length} tracks inspected, scored and ranked. Nothing has been published anywhere.</p>
  <div class="grid g4" style="margin-bottom:18px">
    <div class="card stat"><div class="v">${R.length}</div><div class="l">Tracks analysed</div></div>
    <div class="card stat"><div class="v">${ready}<small> / ${R.length}</small></div><div class="l">Release-ready</div></div>
    <div class="card stat"><div class="v">${vids}</div><div class="l">Videos created</div></div>
    <div class="card stat"><div class="v">${rel}</div><div class="l">Release packages prepared</div></div>
  </div>
  <div class="grid" style="grid-template-columns:1.35fr 1fr">
    <div class="card"><div class="row between"><h2>Top songs</h2><button class="btn sm" data-go="library">Full ranking →</button></div>
      <table>${R.slice(0, 8).map(r => `<tr class="click" data-id="${r.id}"><td style="width:30px" class="dim b">${r.rank}</td><td style="width:56px"><img class="cover sm" src="${coverOf(r)}"></td>
      <td><div class="b">${esc(r.title)}</div><div class="small muted">${esc(r.genre)}</div></td><td>${pill(r.tier)}</td><td style="width:60px">${scoreBox(r.score)}</td>
      <td style="width:44px"><button class="btn sm" data-play="${r.id}">▶</button></td></tr>`).join('')}</table></div>
    <div class="grid" style="align-content:start">
      <div class="card"><h2>Needs your action</h2><div id="liveActions"><p class="muted small">Checking…</p></div></div>
      <div class="card"><h2>Pipeline</h2><div id="livePipe"></div>
      <button class="btn sm" style="margin-top:8px" data-go="processing">Open processing dashboard</button></div>
    </div>
  </div>`;
  $$('tr.click').forEach(tr => tr.onclick = e => { if (e.target.dataset.play) return; go('reports', tr.dataset.id); });
  $$('[data-play]').forEach(b => b.onclick = () => play(song(b.dataset.play)));
  if (window.liveDashboard) window.liveDashboard(fr);
};

VIEWS.library = () => {
  const draw = () => {
    const q = ($('#q')?.value || '').toLowerCase(), tf = $('#tf')?.value || '', sort = $('#sortSel')?.value || 'rank';
    let rows = [...S.lib.report, ...S.quick.map(qs => qs.row)].filter(r => (!q || (r.title + r.genre + r.mood).toLowerCase().includes(q)) && (!tf || r.tier === tf));
    rows.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : sort === 'duration' ? b.duration - a.duration : sort === 'tempo' ? b.tempo - a.tempo : ((b.score ?? -1) - (a.score ?? -1)));
    $('#tbody').innerHTML = rows.map(r => `<tr class="click" data-id="${r.id}"><td class="dim b">${r.rank ?? '–'}</td><td style="width:56px"><img class="cover sm" src="${r.meta ? coverOf(r) : ''}"></td>
      <td><div class="b">${esc(r.title)}</div><div class="small muted">${esc(r.file_name || '')}</div></td><td class="small">${esc(r.genre || '')}</td><td>${pill(r.tier)}</td>
      <td class="small">${fmt(r.duration)}</td><td class="small">${r.tempo ?? ''} bpm · ${esc(r.key || '')}</td>
      <td class="small">${r.lyrics_source === 'artist' ? '<span class="chip">✓ your lyrics</span>' : r.lyrics_source ? '<span class="chip">transcribed</span>' : ''}</td>
      <td class="small">${r.meta ? videosOf(r).length + ' videos' : ''}</td><td>${scoreBox(r.score)}</td><td><button class="btn sm" data-play="${r.id}">▶</button></td></tr>`).join('');
    $$('#tbody tr').forEach(tr => tr.onclick = e => { if (e.target.dataset.play) return; if (song(tr.dataset.id)) go('reports', tr.dataset.id); });
    $$('[data-play]').forEach(b => b.onclick = () => { const r = song(b.dataset.play); if (r) play(r); else { const qq = S.quick.find(x => x.row.id === b.dataset.play); audio.src = url(qq.path); audio.play(); } });
  };
  const tiers = [...new Set(S.lib.report.map(r => r.tier))];
  $('#view').innerHTML = `<h1>Music Library</h1><p class="sub">Every track found on your PC, ranked by overall score.</p>
  <div class="row wrap" style="margin-bottom:14px"><input id="q" class="search" placeholder="Search title, genre, mood…"><select id="tf"><option value="">All verdicts</option>${tiers.map(t => `<option>${esc(t)}</option>`).join('')}</select>
  <select id="sortSel"><option value="rank">Sort: score</option><option value="title">Sort: title</option><option value="duration">Sort: length</option><option value="tempo">Sort: tempo</option></select></div>
  <div class="card" style="padding:6px 8px"><table><thead><tr><th>#</th><th></th><th>Title</th><th>Genre</th><th>Verdict</th><th>Length</th><th>Tempo · key</th><th>Lyrics</th><th>Media</th><th>Score</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;
  ['q', 'tf', 'sortSel'].forEach(i => $('#' + i).oninput = draw); draw();
};

function waveCanvas(r, el) {
  const c = el.querySelector('canvas'), W = c.width = el.clientWidth * 2, H = c.height = el.clientHeight * 2, x = c.getContext('2d');
  const e = r.analysis.energy_1s || [], n = e.length, mn = Math.min(...e.filter(v => v > -60)), mx = Math.max(...e);
  const drawW = () => {
    x.clearRect(0, 0, W, H);
    const h = r.hooks || {};[['30s', '#8b5cf640'], ['15s', '#ec489955']].forEach(([k, col]) => { if (h[k]) { x.fillStyle = col; x.fillRect(h[k].start / r.duration * W, 0, (h[k].end - h[k].start) / r.duration * W, H); } });
    (r.analysis.segments_s || []).forEach(s => { x.fillStyle = '#ffffff22'; x.fillRect(s / r.duration * W, 0, 2, H); });
    const g = x.createLinearGradient(0, 0, W, 0); g.addColorStop(0, '#8b5cf6'); g.addColorStop(1, '#ec4899'); x.fillStyle = g;
    for (let i = 0; i < n; i++) { const v = Math.max(0, (e[i] - mn) / (mx - mn + 1e-9)); const bh = Math.max(2, v * H * .86); x.fillRect(i / n * W + 1, (H - bh) / 2, W / n - 2, bh); }
    if (S.playing && S.playing.id === r.id) { x.fillStyle = '#fff'; x.fillRect(audio.currentTime / r.duration * W, 0, 3, H); }
  };
  drawW(); el.onclick = ev => { const b = el.getBoundingClientRect(); play(r, (ev.clientX - b.left) / b.width * r.duration); };
  const h = () => { if (!document.body.contains(el)) return document.removeEventListener('mp:time', h); drawW(); }; document.addEventListener('mp:time', h);
}

VIEWS.reports = () => {
  const R = S.lib.report; const r = song(S.song) || R[0]; S.song = r.id;
  const techNames = { loudness: 'Loudness', peaks: 'True peak', clipping: 'Clipping', dynamics: 'Dynamics', tonal_balance: 'Tonal balance (mix)', stereo: 'Stereo / mono safety', fidelity: 'Audio fidelity', ending: 'Song ending / finished', vocal_clarity: 'Vocal clarity', crest: 'Punch (peak-to-average)' };
  const artNames = { lyrics: ['Lyrics', 12], structure: ['Song structure', 8], hook: ['Hook / catchiness', 10], vocal_performance: ['Vocal performance', 7], emotion: ['Emotional impact', 8], commercial: ['Commercial potential', 10] };
  $('#view').innerHTML = `<div class="grid" style="grid-template-columns:270px 1fr;align-items:start">
  <div class="card" style="padding:8px;position:sticky;top:0;max-height:calc(100vh - 150px);overflow:auto">${R.map(x => `<div class="row click" data-id="${x.id}" style="padding:8px;border-radius:10px;cursor:pointer;${x.id === r.id ? 'background:#8b5cf622' : ''}">
    <span class="dim small b" style="width:18px">${x.rank}</span><div class="grow" style="min-width:0"><div class="b small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(x.title)}</div><div class="small muted">${esc(x.tier)}</div></div>${scoreBox(x.score)}</div>`).join('')}</div>
  <div>
    <div class="songhead"><img class="cover" src="${coverOf(r)}"><div class="grow"><div class="row" style="gap:8px">${pill(r.tier)}<span class="chip">Rank #${r.rank} of ${R.length}</span>${r.lyrics_source === 'artist' ? '<span class="chip">✓ your lyrics</span>' : '<span class="chip">lyrics transcribed</span>'}</div>
      <h1 style="margin-top:8px">${esc(r.title)}</h1><div class="muted">${esc(r.verdict)}</div>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="pPlay">▶ Play</button><button class="btn" id="pHook">▶ Play 30s hook</button><button class="btn" data-go="lyrics">Lyric editor</button><button class="btn" data-go="studio">Video studio</button>${r.folder ? `<button class="btn" id="pFolder">Open folder</button>` : ''}</div></div>
      <div style="text-align:center">${scoreBox(r.score, true)}<div class="small muted" style="margin-top:6px">overall / 100</div></div></div>
    <div class="wavebox" id="wave"><canvas></canvas></div>
    <div class="small dim" style="margin:6px 0 18px">Energy over time · <span style="color:#c4b5fd">■</span> best 30 s section · <span style="color:#f9a8d4">■</span> best 15 s section · white ticks = detected section changes · click to play from there</div>
    <div class="grid g2" style="margin-bottom:16px">
      <div class="card"><h3>Technical · ${r.technical_total} / 45 (measured)</h3>${Object.entries(r.technical).map(([k, v]) => `<div style="margin:9px 0"><div class="row between small"><span class="b">${techNames[k] || k}</span><span class="muted">${(+v).toFixed(1)} / 5</span></div><div class="bar"><i style="width:${v / 5 * 100}%"></i></div><div class="small dim">${esc(r.technical_why[k])}</div></div>`).join('')}</div>
      <div class="card"><h3>Songcraft & market · ${r.artistic_total ?? '–'} / 55 (A&R review)</h3>${r.artistic_total == null ? '<p class="small muted">Not reviewed yet. This song was added automatically: ask Claude for an A&R review to score the songwriting, hook and market fit.</p>' : ''}${Object.entries(r.artistic || {}).map(([k, v]) => `<div style="margin:9px 0"><div class="row between small"><span class="b">${artNames[k][0]}</span><span class="muted">${v} / ${artNames[k][1]}</span></div><div class="bar"><i style="width:${v / artNames[k][1] * 100}%"></i></div></div>`).join('')}
      <div class="kv" style="margin-top:16px"><div>Genre</div><div>${esc(r.genre)}</div><div>Mood</div><div>${esc(r.mood)}</div><div>Audience</div><div>${esc(r.audience)}</div><div>Tempo · key</div><div>${r.tempo} bpm${r.key ? ' · ' + esc(r.key) : ''}</div><div>Loudness</div><div>${r.lufs.toFixed(1)} LUFS · ${r.true_peak.toFixed(1)} dBTP · LRA ${r.lra.toFixed(1)}</div><div>Length</div><div>${fmt(r.duration)}</div><div>File</div><div class="small">${esc(r.device_path)}</div></div></div>
    </div>
    <div class="card" style="margin-bottom:16px"><h3>Producer's summary</h3><p style="margin:0">${esc(r.summary)}</p></div>
    <div class="grid g3">
      <div class="card"><h3>Strengths</h3><ul class="clean good">${r.strengths.map(s => `<li>${esc(s)}</li>`).join('')}</ul></div>
      <div class="card"><h3>Weaknesses</h3><ul class="clean badl">${r.weaknesses.map(s => `<li>${esc(s)}</li>`).join('')}</ul></div>
      <div class="card" id="fixCard"><h3>Suggested improvements</h3><ul class="clean fixl">${r.improvements.map(s => `<li>${esc(s)}</li>`).join('')}</ul></div>
    </div></div></div>`;
  $$('[data-id]').forEach(d => d.onclick = () => go('reports', d.dataset.id));
  $('#pPlay').onclick = () => play(r, 0); $('#pHook').onclick = () => play(r, r.hooks['30s'].start);
  if ($('#pFolder')) $('#pFolder').onclick = () => window.mp.open(r.folder);
  waveCanvas(r, $('#wave'));
  fixCard(r);
};

// "Fix now": every suggestion says honestly what will happen to it, and the button carries out the ones the app can really do
const FIX_LABEL = { auto: ['MusicPilot does this', '#a78bfa'], done: ['Already done ✓', 'var(--good)'], suno: ['New take in Suno', 'var(--warn)'], you: ['Up to you', 'var(--mute)'] };
async function fixCard(r, results) {
  const box = $('#fixCard'); if (!box || !window.mp.fix) return;
  const fixes = await window.mp.fix.list(r.id); if (!fixes.length) return;
  const todo = fixes.filter(f => f.kind === 'auto' && !f.applied).length;
  const res = {}; (results || []).forEach(x => res[x.index] = x);
  box.innerHTML = `<div class="row between wrap" style="margin-bottom:6px;gap:8px"><h3 style="margin:0">Suggested improvements</h3>
    ${todo ? `<button class="btn pri sm" id="fixNow" title="Applies the release-planning suggestions below. For audio problems use 🩺 Fix it in Song health.">⚡ Apply suggestions (${todo})</button>` : '<span class="small" style="color:var(--good)">✓ All automatic fixes done</span>'}</div>
    ${fixes.map(f => { const [lab, col] = f.applied ? ['✓ Done by MusicPilot', 'var(--good)'] : FIX_LABEL[f.kind]; const x = res[f.index];
      return `<div style="margin:12px 0"><div class="small b">${esc(f.text)}</div>
      <div class="row" style="gap:8px;margin-top:5px"><span class="chip" style="border-color:${col};color:${col}">${lab}</span>${f.kind === 'suno' || f.kind === 'you' ? `<button class="btn sm" data-copyfix="${f.index}">Copy steps</button>` : ''}</div>
      <div class="small muted" style="margin-top:5px">${esc(f.how)}${x && x.result ? ` <b>(${esc(x.result)})</b>` : ''}${x && !x.ok ? `<br><span style="color:var(--bad)">Couldn't do it: ${esc(x.error)}</span>` : ''}</div></div>`; }).join('')}`;
  $$('[data-copyfix]').forEach(b => b.onclick = () => { const f = fixes[+b.dataset.copyfix]; window.mp.copy(`${r.title}: ${f.text}\n${f.how}`); toast('Steps copied'); });
  if ($('#fixNow')) $('#fixNow').onclick = async () => {
    const b = $('#fixNow'); b.disabled = true; b.textContent = 'Applying… (masters can take a minute)';
    const out = await window.mp.fix.apply(r.id);
    if (!out.ok) { toast('Fix failed: ' + out.error); b.disabled = false; b.textContent = '⚡ Try again'; return; }
    const bad = out.results.filter(x => !x.ok).length; toast(bad ? `Done, but ${bad} fix${bad > 1 ? 'es' : ''} couldn't be applied` : 'Fixed ✓ AUTOPILOT will use the changes');
    fixCard(r, out.results);
  };
}

/* ---------------- lyric sync editor ---------------- */
VIEWS.lyrics = () => {
  const R = S.lib.report;
  const r = song(S.song) || R[0]; S.song = r.id;
  const doc = r.lyricsDoc; let L = doc.lines; let tapIdx = 0; S.tap = false;
  const recompute = () => { L.sort((a, b) => a.start - b.start); L.forEach((l, i) => { const nx = L[i + 1] ? L[i + 1].start : l.end + 3; l.end = Math.max(l.start + .3, Math.min(l.end, nx - .05)); l.show_until = Math.max(l.start + 1, Math.min(nx - .05, l.end + 2.5)); }); };
  $('#view').innerHTML = `<div class="row between" style="margin-bottom:6px"><h1>Lyric Sync Editor</h1>${songPicker(R)}</div>
  <p class="sub">${r.lyrics_source === 'artist' ? 'These are <b>your own lyrics</b> (from the song file), timed automatically against the vocal.' : '<b>Transcribed from the audio</b>: please proof-read. MusicPilot never invents lyrics.'} Yellow times were estimated because the vocal was unclear, so check those.</p>
  <div class="card" style="margin-bottom:12px;text-align:center;padding:26px"><div id="liveCur" style="font-size:26px;font-weight:700;min-height:36px"></div><div id="liveNext" class="muted" style="min-height:22px"></div></div>
  <div class="row wrap" style="margin-bottom:12px"><button class="btn pri" id="tapBtn">⏺ Tap-sync mode</button><button class="btn" id="saveBtn">💾 Save</button><button class="btn" id="remakeBtn">🎬 Save &amp; re-make videos</button><button class="btn" id="chkBtn">${r.userState?.lyricsChecked ? '✓ Lyrics checked' : 'Mark lyrics as checked'}</button><button class="btn" id="lrcBtn">Export .lrc</button><button class="btn" id="srtBtn">Export .srt</button><button class="btn" id="addBtn">+ Add line</button><span class="grow"></span><span class="small muted">Click a time to play from it · ◀ ▶ nudge 0.1 s</span></div>
  <div id="tapInfo" class="tapbanner hide"><b>Tap-sync is on.</b> Play the song and press <b>SPACE</b> (or <b>Enter</b>) exactly when each highlighted line starts. <b>Backspace</b> = go back one line · <b>Esc</b> = stop.</div>
  <div class="lyr" id="lyr"></div>`;
  bindPicker(() => VIEWS.lyrics());
  const list = () => {
    $('#lyr').innerHTML = L.map((l, i) => `<div class="ln ${l.interpolated || (l.matched != null && l.matched < .6) ? 'weak' : ''} ${l.display === false ? 'hidden' : ''}" data-i="${i}">
      <span class="dim small">${i + 1}</span><span class="tm" data-play="${i}">${fmtMs(l.start)}</span><input class="txt" value="${esc(l.text)}" data-t="${i}">
      <span class="row" style="gap:4px"><button class="btn sm" data-n="${i}" data-d="-0.1">◀</button><button class="btn sm" data-n="${i}" data-d="0.1">▶</button><button class="btn sm" data-h="${i}" title="Show / hide in videos">${l.display === false ? '👁‍🗨' : '👁'}</button><button class="btn sm" data-x="${i}" title="Delete line">✕</button></span></div>`).join('');
    $$('[data-play]', $('#lyr')).forEach(e => e.onclick = () => play(r, Math.max(0, L[+e.dataset.play].start - .5), 'orig'));
    $$('[data-t]').forEach(e => e.onchange = () => { L[+e.dataset.t].text = e.value; L[+e.dataset.t].words = []; });
    $$('[data-n]').forEach(e => e.onclick = () => { const l = L[+e.dataset.n], d = +e.dataset.d; l.start = Math.max(0, l.start + d); l.end += d; (l.words || []).forEach(w => { w.s += d; w.e += d; }); l.interpolated = false; recompute(); list(); });
    $$('[data-h]').forEach(e => e.onclick = () => { const l = L[+e.dataset.h]; l.display = l.display === false; list(); });
    $$('[data-x]').forEach(e => e.onclick = () => { L.splice(+e.dataset.x, 1); recompute(); list(); });
  };
  list();
  const onTime = ev => {
    if (!document.body.contains($('#lyr'))) return document.removeEventListener('mp:time', onTime);
    const t = ev.detail; const i = S.tap ? tapIdx : L.findIndex(l => t >= l.start && t < l.show_until);
    $$('.ln').forEach(el => el.classList.toggle('cur', +el.dataset.i === i));
    $('#liveCur').textContent = i >= 0 && L[i] ? L[i].text : ''; $('#liveNext').textContent = i >= 0 && L[i + 1] ? L[i + 1].text : '';
  };
  document.addEventListener('mp:time', onTime);
  const key = e => {
    if (!document.body.contains($('#lyr'))) return document.removeEventListener('keydown', key, true);
    if (!S.tap) return;
    if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); e.stopPropagation(); const l = L[tapIdx]; if (!l) return; const t = audio.currentTime - .05, d = t - l.start; l.start = t; l.end = Math.max(t + .3, l.end + d); (l.words || []).forEach(w => { w.s += d; w.e += d; }); l.interpolated = false; if (L[tapIdx - 1]) L[tapIdx - 1].end = Math.min(L[tapIdx - 1].end, t - .05); tapIdx++; recompute(); list(); onTime({ detail: audio.currentTime }); $('.ln.cur')?.scrollIntoView({ block: 'center' }); }
    if (e.code === 'Backspace') { e.preventDefault(); tapIdx = Math.max(0, tapIdx - 1); onTime({ detail: audio.currentTime }); }
    if (e.code === 'Escape') { S.tap = false; $('#tapInfo').classList.add('hide'); $('#tapBtn').textContent = '⏺ Tap-sync mode'; }
  };
  document.addEventListener('keydown', key, true);
  $('#tapBtn').onclick = () => { S.tap = !S.tap; $('#tapInfo').classList.toggle('hide', !S.tap); $('#tapBtn').textContent = S.tap ? '⏹ Stop tap-sync' : '⏺ Tap-sync mode'; if (S.tap) { tapIdx = 0; play(r, 0, 'orig'); } };
  $('#addBtn').onclick = () => { const t = S.playing?.id === r.id ? audio.currentTime : (L.at(-1)?.end || 0) + 1; L.push({ text: 'New line', section: '', start: t, end: t + 2, show_until: t + 3, display: true, words: [] }); recompute(); list(); };
  $('#chkBtn').onclick = async () => { r.userState = Object.assign({}, r.userState, { lyricsChecked: !r.userState?.lyricsChecked }); await window.mp.writeJSON(dataPath('user', r.id + '.json'), r.userState); toast(r.userState.lyricsChecked ? 'Marked as checked: AUTOPILOT may now use these lyrics' : 'Unmarked'); VIEWS.lyrics(); };
  $('#saveBtn').onclick = async () => { recompute(); await window.mp.writeJSON(dataPath('lyrics', r.id + '.json'), doc); toast('Lyrics saved. Tap "Save & re-make videos" to put them in the videos'); };
  $('#remakeBtn').onclick = async () => { recompute(); await window.mp.writeJSON(dataPath('lyrics', r.id + '.json'), doc); await window.mp.auto.remake(r.id); toast('Saved. Re-making the lyric video and Shorts in the background (progress on the AUTOPILOT page)'); };
  const exportTo = async (ext, body) => { const p = r.folder ? `${r.folder}${window.mp.sep}lyrics_edited.${ext}` : await window.mp.saveDialog(`${r.title}.${ext}`, [{ name: ext, extensions: [ext] }]); if (!p) return; await window.mp.writeText(p, body); toast('Saved ' + p.split(/[\\/]/).pop()); window.mp.show(p); };
  $('#lrcBtn').onclick = () => exportTo('lrc', [`[ti:${r.title}]`, `[ar:${r.meta.artist}]`, ...L.filter(l => l.display !== false).map(l => `[${String(Math.floor(l.start / 60)).padStart(2, '0')}:${(l.start % 60).toFixed(2).padStart(5, '0')}]${l.text}`)].join('\n'));
  $('#srtBtn').onclick = () => { const f = s => new Date(s * 1000).toISOString().substr(11, 12).replace('.', ','); exportTo('srt', L.filter(l => l.display !== false).map((l, i) => `${i + 1}\n${f(l.start)} --> ${f(l.show_until)}\n${l.text}\n`).join('\n')); };
};

/* ---------------- video studio ---------------- */
VIEWS.studio = () => {
  const R = S.lib.report; const r = song(S.song) || R[0]; S.song = r.id;
  const vids = videosOf(r);
  $('#view').innerHTML = `<div class="row between" style="margin-bottom:6px"><h1>Video Studio</h1>${songPicker(R)}</div>
  <p class="sub">Finished videos for this song, plus a live renderer. Edit lyrics, change the format or add your own background photo, then render a new version.</p>
  <h2>Finished videos (${vids.length})</h2>
  ${vids.length ? `<div class="vidgrid" style="margin-bottom:26px">${vids.map(v => `<div class="vid"><video src="${url(v.path)}#t=1.5" controls preload="metadata" style="border-radius:0;${/vertical|9x16/.test(v.name) ? 'aspect-ratio:9/16;object-fit:contain' : 'aspect-ratio:16/9'}"></video><div class="meta"><div class="b small">${esc(v.name)}</div><div class="row between"><span class="small muted">${(v.size / 1048576).toFixed(1)} MB</span><button class="btn sm" data-show="${esc(v.path)}">Show file</button></div></div></div>`).join('')}</div>` : '<div class="note info" style="margin-bottom:22px">No videos rendered for this song yet. Use the renderer below.</div>'}
  <h2>Renderer</h2>
  <div class="grid" style="grid-template-columns:1fr 300px;align-items:start">
    <div class="stage"><canvas id="cv" width="1920" height="1080"></canvas></div>
    <div class="card"><div class="grid" style="gap:12px">
      <label class="small b">Format<select id="asp" style="width:100%;margin-top:4px"><option value="16:9">YouTube 16:9 (1920×1080)</option><option value="9:16">TikTok / Shorts 9:16 (1080×1920)</option><option value="1:1">Square 1:1 (1080×1080)</option></select></label>
      <label class="small b">Section<select id="sec" style="width:100%;margin-top:4px"><option value="full">Full song</option><option value="30s">Best 30 s (${fmt(r.hooks['30s'].start)})</option><option value="15s">Best 15 s (${fmt(r.hooks['15s'].start)})</option><option value="custom">Custom…</option></select></label>
      <div class="row hide" id="customRow"><input id="cs" type="number" step="0.5" min="0" style="width:50%" placeholder="start (s)" value="${r.hooks['30s'].start}"><input id="cd" type="number" step="1" min="5" style="width:50%" placeholder="length (s)" value="20"></div>
      <label class="small b">Background photo (optional)<input id="bgf" type="file" accept="image/*" style="width:100%;margin-top:4px"></label>
      <div class="small dim">Use your own photos for the realistic look. Avoid images you don't own the rights to.</div>
      <button class="btn" id="prev">▶ Preview</button>
      <button class="btn pri" id="remakeAll">🎬 Re-make all 3 videos</button><div class="small dim" style="margin-top:-6px">Full video + 30 s and 15 s Shorts with the current lyrics, in the background. Old ones are kept as "(previous)".</div>
      <button class="btn" id="rend">⏺ Render &amp; save this one live</button>
      <div class="progress"><i id="rprog" style="width:0"></i></div><div class="small muted" id="rstat">Rendering runs in real time: a 3-minute song takes 3 minutes.</div>
    </div></div>
  </div>`;
  bindPicker(() => VIEWS.studio());
  $$('[data-show]').forEach(b => b.onclick = () => window.mp.show(b.dataset.show));
  const cv = $('#cv'); let bgImage = null, raf = null, rec = null;
  const opts = () => {
    const sec = $('#sec').value; let start = 0, dur = r.duration;
    if (sec === '30s' || sec === '15s') { start = r.hooks[sec].start; dur = r.hooks[sec].end - start; }
    if (sec === 'custom') { start = +$('#cs').value || 0; dur = Math.min(+$('#cd').value || 20, r.duration - start); }
    return { id: r.id, theme: r.meta.theme, lines: r.lyricsDoc.lines, title: r.title, artist: r.meta.artist || '', mode: sec === 'full' ? 'full' : 'short', start, dur, energy: normEnergy(r), tempo: r.tempo, bgImage };
  };
  const setSize = () => { const a = $('#asp').value; [cv.width, cv.height] = a === '16:9' ? [1920, 1080] : a === '9:16' ? [1080, 1920] : [1080, 1080]; cv.style.maxHeight = a === '16:9' ? '' : '62vh'; };
  const th = r.meta.theme; const fontsReady = Promise.all([`40px "${th.font}"`, `600 40px "${th.font}"`, `500 40px "${th.font2 || th.font}"`, '600 40px Montserrat'].map(f => document.fonts.load(f))).catch(() => { });
  const still = async () => { await fontsReady; setSize(); const o = opts(); new LyricRenderer(cv, o).draw(o.start + Math.min(o.dur * .3, 12)); };
  ['asp', 'sec', 'cs', 'cd'].forEach(i => $('#' + i).oninput = () => { $('#customRow').classList.toggle('hide', $('#sec').value !== 'custom'); still(); });
  $('#bgf').onchange = e => { const f = e.target.files[0]; if (!f) { bgImage = null; return still(); } const im = new Image(); im.onload = () => { bgImage = im; still(); }; im.src = URL.createObjectURL(f); };
  still();
  const runLoop = (o, rend, onEnd) => {
    cancelAnimationFrame(raf);
    const tick = () => { const t = audio.currentTime; rend.draw(t); $('#rprog').style.width = Math.min(100, (t - o.start) / o.dur * 100) + '%'; if (t >= o.start + o.dur || audio.paused && !rec) { if (t >= o.start + o.dur) audio.pause(); onEnd && onEnd(); return; } raf = requestAnimationFrame(tick); };
    tick();
  };
  $('#prev').onclick = async () => { await fontsReady; setSize(); const o = opts(); const rend = new LyricRenderer(cv, o); play(r, o.start, 'orig'); runLoop(o, rend); };
  $('#remakeAll').onclick = async () => { await window.mp.auto.remake(r.id); toast('Re-making the videos in the background (progress on the AUTOPILOT page)'); };
  $('#rend').onclick = () => doRender().catch(e => { $('#rend').disabled = false; $('#rstat').textContent = 'Render failed: ' + e.message; });
  const doRender = async () => {
    await fontsReady; setSize(); const o = opts(); const rend = new LyricRenderer(cv, o);
    const actx = new AudioContext(); const el = new Audio(); el.preload = 'auto'; el.src = url(r.device_path);
    const srcN = actx.createMediaElementSource(el), dest = actx.createMediaStreamDestination(); srcN.connect(dest); srcN.connect(actx.destination);
    const stream = new MediaStream([...cv.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
    const mime = types.find(t => MediaRecorder.isTypeSupported(t)); const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: cv.width > 1500 || cv.height > 1500 ? 10e6 : 6e6, audioBitsPerSecond: 256000 });
    const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    $('#rend').disabled = true; $('#rstat').textContent = 'Rendering… keep this window open.';
    await new Promise((res, rej) => { el.onloadedmetadata = res; el.onerror = () => rej(new Error('could not open the audio file')); }); el.currentTime = o.start; await new Promise(res => { el.onseeked = res; setTimeout(res, 1500); }); audio.pause();
    rec.start(1000); await el.play();
    const tick = () => { const t = el.currentTime; rend.draw(t); $('#rprog').style.width = Math.min(100, (t - o.start) / o.dur * 100) + '%'; if (t >= o.start + o.dur || el.ended) { el.pause(); rec.stop(); return; } raf = requestAnimationFrame(tick); };
    tick();
    rec.onstop = async () => {
      const blob = new Blob(chunks, { type: mime }); const a = $('#asp').value.replace(':', 'x'); const name = `studio_${a}_${$('#sec').value}_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.${ext}`;
      const dir = r.folder || (S.lib.root + window.mp.sep + 'Songs' + window.mp.sep + r.title);
      const p = await window.mp.writeBinary(dir + window.mp.sep + name, new Uint8Array(await blob.arrayBuffer()));
      rec = null; actx.close(); $('#rend').disabled = false; $('#rstat').textContent = 'Saved: ' + name; toast('Video saved'); window.mp.show(p);
    };
  };
};
function normEnergy(r) { const e = r.analysis.energy_1s || []; const s = [...e].sort((a, b) => a - b); const lo = s[Math.floor(s.length * .05)], hi = s[Math.floor(s.length * .95)]; return e.map(v => Math.max(0, Math.min(1, (v - lo) / (hi - lo + 1e-9)))); }

/* ---------------- social export centre ---------------- */
function parseSections(txt) { const out = {}; let k = null; for (const line of (txt || '').split('\n')) { const m = line.match(/^([A-Z][A-Z /+]+):\s*(.*)$/); if (m && !line.startsWith('  ')) { k = m[1].trim(); out[k] = m[2] ? m[2] + '\n' : ''; } else if (k) out[k] += line + '\n'; } for (const x in out) out[x] = out[x].trim(); return out; }
function copyBox(label, text) { const id = 'cb' + Math.random().toString(36).slice(2); setTimeout(() => { const b = document.getElementById(id); if (b) b.onclick = () => { window.mp.copy(text); toast(label + ' copied'); }; }); return `<h3 style="margin-top:14px">${esc(label)}</h3><div class="copybox"><button class="btn sm" id="${id}">Copy</button>${esc(text)}</div>`; }
VIEWS.social = async () => {
  const R = S.lib.report.filter(r => filesOf(r, p => /social\//.test(p)).length); if (!R.length) { $('#view').innerHTML = '<div class="empty">No social packages yet.</div>'; return; }
  const r = R.find(x => x.id === S.song) || R[0]; S.song = r.id;
  const get = async n => { const f = filesOf(r, p => p.endsWith('social/' + n))[0]; return f ? await window.mp.readText(f.path) : ''; };
  const yt = parseSections(await get('youtube.txt')), s30 = parseSections(await get('shorts_tiktok_30s.txt')), s15 = parseSections(await get('shorts_tiktok_15s.txt'));
  const img = n => filesOf(r, p => p.includes('artwork/' + n))[0];
  const vid = n => videosOf(r).find(v => v.name.includes(n));
  $('#view').innerHTML = `<div class="row between" style="margin-bottom:6px"><h1>Social Export Centre</h1>${songPicker(R)}</div>
  <p class="sub">Upload-ready files and copy for YouTube, YouTube Shorts and TikTok. <b>Nothing has been posted</b>: uploading needs your own accounts.</p>
  <div class="note" style="margin-bottom:16px">Before posting, confirm your Suno plan allows commercial use (see Spotify Release). On YouTube, tick "Altered or synthetic content", and on TikTok switch on the AI-generated label.</div>
  <div class="grid g3" style="margin-bottom:18px">
    ${[['full_youtube', 'YouTube · full lyric video'], ['vertical_30s', 'Shorts / TikTok · 30 s'], ['vertical_15s', 'Shorts / TikTok · 15 s']].map(([k, l]) => { const v = vid(k); return `<div class="vid">${v ? `<video src="${url(v.path)}#t=1.5" controls preload="metadata" style="border-radius:0;aspect-ratio:${k.startsWith('full') ? '16/9' : '9/16'};max-height:340px;object-fit:contain"></video>` : '<div class="empty">Not rendered</div>'}<div class="meta row between"><span class="b small">${l}</span>${v ? `<button class="btn sm" data-show="${esc(v.path)}">Show file</button>` : ''}</div></div>`; }).join('')}
  </div>
  <div class="grid g2">
    <div class="card"><h2>YouTube</h2>${copyBox('Title', yt['TITLE'] || '')}${copyBox('Description', yt['DESCRIPTION'] || '')}${copyBox('Tags', yt['TAGS'] || '')}
      <div class="small muted" style="margin-top:10px">${esc(yt['SETTINGS'] || '')}</div>
      <div class="row" style="margin-top:12px">${img('youtube_thumbnail') ? `<img src="${url(img('youtube_thumbnail').path)}" style="width:220px;border-radius:10px"><button class="btn sm" data-show="${esc(img('youtube_thumbnail').path)}">Thumbnail file</button>` : ''}</div></div>
    <div class="card"><h2>Shorts & TikTok</h2>
      <div class="small muted">30 s clip starts at ${fmt(r.hooks['30s'].start)} ("${esc(r.hooks['30s'].first_line)}") · 15 s clip at ${fmt(r.hooks['15s'].start)}</div>
      ${copyBox('Caption options', (s30['CAPTION OPTIONS'] || '').split('\n').map(x => x.trim()).join('\n'))}${copyBox('Hashtags', s30['HASHTAGS'] || '')}${copyBox('Shorts title', s30['SHORTS TITLE'] || '')}
      <h3 style="margin-top:14px">Promo artwork</h3><div class="row">${['promo_post', 'promo_story', 'cover_3000'].map(n => img(n) ? `<img src="${url(img(n).path)}" title="${n}" style="height:120px;border-radius:8px;cursor:pointer" data-show="${esc(img(n).path)}">` : '').join('')}</div>
      <div class="small dim" style="margin-top:12px">TikTok tip: once the song is live via your distributor, it appears in TikTok's sound library, so others can make videos with it.</div></div>
  </div>
  <div class="row" style="margin-top:16px"><button class="btn" id="openSoc">Open this song's folder</button></div>`;
  bindPicker(() => VIEWS.social()); $$('[data-show]').forEach(b => b.onclick = () => window.mp.show(b.dataset.show)); $('#openSoc').onclick = () => window.mp.open(r.folder);
};

/* ---------------- spotify release ---------------- */
VIEWS.release = async () => {
  const R = S.lib.report.filter(r => filesOf(r, p => /release\/metadata\.json$/.test(p)).length);
  const r = R.find(x => x.id === S.song) || R[0]; S.song = r.id;
  const mdFile = filesOf(r, p => /release\/metadata\.json$/.test(p))[0]; const md = JSON.parse(await window.mp.readText(mdFile.path));
  const us = r.userState = Object.assign({ checks: {}, fields: {} }, r.userState);
  const F = Object.assign({ primary_artist: md.primary_artist, songwriters: '', composers: '', copyright_owner: '', label: '', suggested_release_date: md.suggested_release_date, explicit: md.explicit ? 'Yes' : 'No' }, us.fields);
  const master = masterOf(r); const done = md.blockers.filter((b, i) => us.checks[i]).length;
  const dist = S.lib.distributors || [];
  $('#view').innerHTML = `<div class="row between" style="margin-bottom:6px"><h1>Spotify Release</h1>${songPicker(R, null, 'Release')}</div>
  <p class="sub">Everything a distributor asks for, prepared. Spotify doesn't take uploads directly: releases go through a distributor such as RouteNote (free).</p>
  <div class="note ${done === md.blockers.length ? 'ok' : ''}" style="margin-bottom:16px"><b>Status: prepared, NOT uploaded.</b> ${done}/${md.blockers.length} pre-release checks ticked.${done === md.blockers.length ? ' Ready for you to submit to your distributor.' : ''}</div>
  <div class="grid" style="grid-template-columns:1fr 340px;align-items:start">
    <div class="grid" style="gap:16px">
      <div class="card"><h2>Before you upload</h2>${md.blockers.map((b, i) => `<label class="check ${us.checks[i] ? 'done' : ''}"><input type="checkbox" data-c="${i}" ${us.checks[i] ? 'checked' : ''}><span class="small">${esc(b)}</span></label>`).join('')}</div>
      <div class="card"><h2>Your details <span class="small muted">(saved on this PC only)</span></h2>
        <div class="grid g2">${[['primary_artist', 'Artist name'], ['songwriters', 'Songwriter(s): your legal name'], ['composers', 'Composer(s)'], ['copyright_owner', 'Copyright owner (℗ / ©)'], ['label', 'Label (optional)'], ['suggested_release_date', 'Release date (a Friday)'], ['explicit', 'Explicit lyrics?']].map(([k, l]) => `<label class="small b">${l}<input data-f="${k}" value="${esc(F[k])}" style="width:100%;margin-top:4px" ${k === 'suggested_release_date' ? 'type="date"' : ''}></label>`).join('')}</div>
        <div class="row" style="margin-top:14px"><button class="btn pri" id="saveMd">Save & export final metadata</button><span class="small muted" id="mdStat"></span></div></div>
      <div class="card"><h2>Metadata</h2><div class="kv">${[['Title', md.title], ['Release type', md.release_type], ['Genre', md.genre_detail], ['Mood', md.mood], ['Language', md.language], ['Duration', md.duration], ['BPM · key', md.bpm + ' · ' + md.key], ['Preview clip start', fmt(md.preview_start_seconds)], ['ISRC / UPC', 'Assigned free by the distributor'], ['AI disclosure', 'AI-generated (Suno) ' + (md.ai_disclosure.song_link || '')], ['Description', md.description]].map(([a, b]) => `<div>${a}</div><div>${esc(b)}</div>`).join('')}</div></div>
      <div class="card"><h2>Free distributors (researched December 2026)</h2><table><thead><tr><th>Service</th><th>Cost</th><th>You keep</th><th>AI music</th><th>Notes</th><th></th></tr></thead><tbody>${dist.map(d => `<tr><td class="b">${esc(d.name)}${d.recommended ? ' <span class="pill t-ready">Recommended</span>' : ''}</td><td class="small">${esc(d.cost)}</td><td class="small">${esc(d.keep)}</td><td class="small">${esc(d.ai)}</td><td class="small muted">${esc(d.notes)}</td><td><button class="btn sm" data-url="${esc(d.url)}">Open</button></td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="grid" style="gap:16px">
      <div class="card"><img src="${coverOf(r)}" style="width:100%;border-radius:12px"><div class="small muted" style="margin-top:8px">3000 × 3000 JPG · original artwork, no third-party images</div></div>
      <div class="card"><h2>Audio master</h2>${master ? `<div class="kv small"><div>File</div><div>${esc(master.name)}</div><div>Loudness</div><div>${md.mastering.after.lufs.toFixed(1)} LUFS (was ${md.mastering.before.lufs.toFixed(1)})</div><div>True peak</div><div>${md.mastering.after.tp.toFixed(1)} dBTP (was ${md.mastering.before.tp.toFixed(1)})</div><div>Processing</div><div>${esc(md.mastering.processing)}</div></div>
        <div class="row wrap" style="margin-top:12px"><button class="btn sm" id="pm">▶ Play master</button><button class="btn sm" id="ab">A/B with original</button><button class="btn sm pri" id="wav">Export WAV (other distributors)</button></div><div class="small dim" style="margin-top:8px">Masters are lossless FLAC, which RouteNote takes directly (it doesn't accept WAV). "Export WAV" is only for distributors that want WAV.</div>` : '<div class="muted">No master</div>'}</div>
      <div class="card"><h2>Files</h2><div class="row wrap"><button class="btn sm" id="of">Open release folder</button><button class="btn sm" id="rs">Release sheet</button></div></div>
    </div>
  </div>`;
  bindPicker(() => VIEWS.release());
  const persist = () => window.mp.writeJSON(dataPath('user', r.id + '.json'), us);
  $$('[data-c]').forEach(c => c.onchange = () => { us.checks[c.dataset.c] = c.checked; persist(); VIEWS.release(); });
  $$('[data-url]').forEach(b => b.onclick = () => window.mp.url(b.dataset.url));
  $('#saveMd').onclick = async () => {
    $$('[data-f]').forEach(i => us.fields[i.dataset.f] = i.value.trim()); await persist();
    const f = us.fields, fin = Object.assign({}, md, { primary_artist: f.primary_artist, songwriters: f.songwriters || md.songwriters, composers: f.composers || md.composers, label: f.label, explicit: /^y/i.test(f.explicit), suggested_release_date: f.suggested_release_date,
      copyright_p_line: f.copyright_owner ? `℗ ${(f.suggested_release_date || '2027').slice(0, 4)} ${f.copyright_owner}` : md.copyright_p_line, copyright_c_line: f.copyright_owner ? `© ${(f.suggested_release_date || '2027').slice(0, 4)} ${f.copyright_owner}` : md.copyright_c_line });
    const dir = mdFile.path.replace(/[\\/][^\\/]+$/, ''); await window.mp.writeJSON(dir + window.mp.sep + 'metadata_final.json', fin);
    const missing = ['songwriters', 'composers', 'copyright_owner'].filter(k => !f[k]); $('#mdStat').textContent = missing.length ? 'Saved. Still missing: ' + missing.join(', ') : 'Saved metadata_final.json ✓'; toast('Metadata saved');
  };
  if (master) {
    $('#pm').onclick = () => { $('#srcSel').value = 'master'; play(r, r.hooks['30s'].start, 'master'); };
    $('#ab').onclick = () => { const t = S.playing?.id === r.id ? audio.currentTime : r.hooks['30s'].start; const nx = $('#srcSel').value === 'master' ? 'orig' : 'master'; $('#srcSel').value = nx; audio.dataset.src = ''; play(r, t, nx); toast(nx === 'master' ? 'Now: release master' : 'Now: original'); };
    $('#wav').onclick = async () => { $('#wav').disabled = true; $('#wav').textContent = 'Exporting…'; try { const p = await MPAudio.exportWav(master.path, master.path.replace(/\.(flac|wav|mp3)$/i, '') + ' (upload).wav'); toast('WAV exported'); window.mp.show(p); } catch (e) { toast('Export failed: ' + e.message); } $('#wav').disabled = false; $('#wav').textContent = 'Export WAV (other distributors)'; };
  }
  $('#of').onclick = () => window.mp.open(mdFile.path.replace(/[\\/][^\\/]+$/, ''));
  $('#rs').onclick = () => { const f = filesOf(r, p => /RELEASE SHEET/.test(p))[0]; if (f) window.mp.open(f.path); };
};

/* ---------------- processing ---------------- */
VIEWS.processing = async () => {
  const fr = S.lib.finalReport || {}; const roots = S.roots || (S.roots = await window.mp.scanDefaults());
  $('#view').innerHTML = `<h1>Processing</h1><p class="sub">Pipeline status, and a scanner that finds new music on this PC and checks it on the spot.</p>
  <div class="grid g2" style="margin-bottom:18px">
    <div class="card"><h2>Pipeline status</h2>${(fr.pipeline || []).map(p => `<div style="margin:10px 0"><div class="row between"><span class="b small">${esc(p.stage)}</span><span class="pill ${p.status === 'done' ? 't-ready' : p.status === 'partial' ? 't-fix' : 't-not'}">${p.status === 'done' ? 'Complete' : p.status === 'partial' ? 'Partly done' : 'Blocked'}</span></div><div class="progress" style="margin:6px 0"><i style="width:${p.pct ?? (p.status === 'done' ? 100 : 50)}%"></i></div><div class="small muted">${esc(p.detail)}</div></div>`).join('')}</div>
    <div class="card"><h2>What still needs account access</h2>${(fr.needs_access || []).map(a => `<div class="check"><span class="statusdot" style="background:var(--warn);margin-top:7px"></span><div class="small"><b>${esc(a.item)}</b><div class="muted">${esc(a.why)}</div></div></div>`).join('')}</div>
  </div>
  <div class="card"><div class="row between"><h2>Scan for new music</h2><div class="row"><button class="btn sm" id="addRoot">+ Add folder</button><button class="btn pri sm" id="scanBtn">Scan now</button></div></div>
    <div class="row wrap" style="margin-bottom:10px">${roots.map(r => `<span class="chip">📁 ${esc(r)}</span>`).join('')}</div>
    <div id="scanOut" class="small muted">Scans your Music, Downloads, Documents and Desktop folders. Nothing is moved or changed.</div></div>`;
  $('#addRoot').onclick = async () => { const f = await window.mp.pickFolder(); if (f) { roots.push(f); VIEWS.processing(); } };
  $('#scanBtn').onclick = async () => {
    $('#scanOut').innerHTML = 'Scanning…'; const known = S.lib.report.map(r => r.device_path);
    const found = await window.mp.scan(roots, known); const fresh = found.filter(f => !f.known);
    $('#scanOut').innerHTML = `<p>Found <b>${found.length}</b> audio files · <b>${found.length - fresh.length}</b> already in your library · <b>${fresh.length}</b> new.</p>
    <table><thead><tr><th>File</th><th>Size</th><th>Status</th><th></th></tr></thead><tbody>${fresh.map((f, i) => `<tr><td><div class="b small">${esc(f.name)}</div><div class="small dim">${esc(f.path)}</div></td><td class="small">${(f.size / 1048576).toFixed(1)} MB</td><td class="small" id="qs${i}">Not analysed</td><td><button class="btn sm" data-q="${i}">Analyse</button></td></tr>`).join('')}</tbody></table>
    ${fresh.length ? '<div class="note info" style="margin-top:12px">On-device analysis measures loudness, peaks, clipping, dynamics, stereo and whether the song is finished, scored out of 30. A full review (lyrics, vocal clarity, hooks and A&amp;R verdict) needs the full MusicPilot pipeline: ask Claude to "add my new songs to MusicPilot".</div>' : ''}`;
    $$('[data-q]').forEach(b => b.onclick = async () => {
      const f = fresh[+b.dataset.q], cell = $('#qs' + b.dataset.q); b.disabled = true;
      try {
        const a = await MPAudio.analyse(f.path, s => cell.textContent = s + '…'); const t = a.technical;
        cell.innerHTML = `<b>${t.total.toFixed(1)} / 30</b> · ${a.lufs.toFixed(1)} LUFS · peak ${a.peak_db.toFixed(1)} dB · ${t.why.ending}`;
        const id = 'quick-' + f.name.replace(/\W+/g, '-').toLowerCase();
        S.quick = S.quick.filter(q => q.row.id !== id);
        S.quick.push({ path: f.path, row: { id, title: f.name.replace(/\.[^.]+$/, ''), file_name: f.path, genre: '—', mood: '', tier: 'Quick scan', duration: a.duration, tempo: '', key: '', score: Math.round(t.total / 30 * 45 + 27), lyrics_source: '' } });
        await window.mp.writeJSON(dataPath('quickscans', id + '.json'), { path: f.path, analysed: new Date().toISOString(), ...a });
      } catch (e) { cell.textContent = 'Could not analyse: ' + e.message; }
      b.disabled = false;
    });
  };
};

/* ---------------- boot ---------------- */
// the local song maker (ACE-Step) is hidden unless "Show local song maker (experimental)" is ticked in Settings
function applyMenuSettings(st) { const a = $('nav a[data-view="song"]'); if (a) a.style.display = st && st.showSongMaker ? '' : 'none'; }
window.mp.app.settings().then(applyMenuSettings).catch(() => applyMenuSettings({}));
document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); });
(async () => {
  let lib = await window.mp.load();
  if (!lib) {
    welcome();
    return;
  }
  S.lib = lib; boot();
})();
function welcome() {
  $('#view').innerHTML = `<div class="empty"><h1>Welcome to MusicPilot AI</h1><p>Choose your <b>MusicPilot</b> folder (in your Music folder) to load your library.</p><button class="btn pri" id="pick">Choose folder…</button>
    <p style="margin-top:26px">Or skip that and fix some songs straight away:</p><button class="btn" id="fixOnly">🩺 Fix songs in a folder</button></div>`;
  $('#pick').onclick = async () => { const l = await window.mp.pickLibrary(); if (l) { if (S.noLibrary) return location.reload(); S.lib = l; boot(); } else toast("That folder doesn't contain a MusicPilot library"); };
  $('#fixOnly').onclick = () => { S.lib = { root: null, report: [], finalReport: null, distributors: [] }; S.noLibrary = true; boot(); };
}
function boot() {
  $('#libpath').innerHTML = S.lib.root ? `Library<br><span style="color:var(--muted)">${esc(S.lib.root)}</span><br>runs offline · £0` : 'No library loaded<br>runs offline · £0';
  if (S.noLibrary) {   // fix-only mode: every page except Fix Songs asks for the library folder
    for (const v of Object.keys(VIEWS)) if (v !== 'fix' && v !== 'suno') VIEWS[v] = () => welcome();
    return go('fix');
  }
  go('dashboard');
}
