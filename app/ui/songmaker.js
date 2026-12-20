// MusicPilot AI — "Make a song": your own song generator, free and local (ACE-Step 1.5 on your graphics card).
// Sings only the lyrics you paste. No lyrics = instrumental. Every take is kept, saved with its lyrics, style and seed,
// then checked, fixed and given videos automatically. Nothing is uploaded.
(function () {
  const SM = window.mp.song;
  const st = (S.sm = S.sm || { form: { title: '', style: '', lyrics: '', length: 'auto', language: 'en' }, install: null, gen: null, warn: [], status: null, autoStarted: false, failed: null });
  const gb = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
  const mins = (s) => s == null || !isFinite(s) ? '' : s < 90 ? Math.round(s) + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h';
  const PART = { python: 'Python (private copy)', 'python-packages': 'AI engine (PyTorch + CUDA)', acestep: 'ACE-Step code', vae: 'Audio decoder', 'text-encoder': 'Text reader', 'dit-turbo': 'Song model (2B turbo)', 'dit-xl-turbo': 'Song model (XL 4B)', 'lm-0.6B': 'Song planner 0.6B', 'lm-1.7B': 'Song planner 1.7B', 'lm-4B': 'Song planner 4B' };
  // same rule as services/songmaker autoDuration: about 4 s per sung line plus intro/outro
  const autoDuration = (lyrics, max = 360) => { const lines = String(lyrics || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean); if (!lines.length) return 120; const sec = lines.filter((l) => /^\[.*\]$/.test(l)).length; return Math.max(60, Math.min(max, Math.round(20 + (lines.length - sec) * 4.2 + sec * 2))); };
  const STAGE = { load: 'Loading the song model', generate: 'Making your song' };
  const STATUS = { needs_review: 'Waiting to be checked', queued: 'Waiting to be checked', processing: 'Checking, fixing and making videos', done: 'In your library ✓', error: 'Library import failed', duplicate: 'Already in library' };

  SM.onEvent((_e, ev) => {
    if (ev.type === 'install') { st.install = ev.phase === 'done' ? null : ev; if (ev.phase === 'error') st.installError = ev; if (ev.phase === 'done') { st.installError = null; } }
    if (ev.type === 'generate') st.gen = ev;
    if (ev.type === 'warning') st.warn = [...st.warn.slice(-2), ev.message];
    if (ev.type === 'failed') { st.failed = ev; st.gen = null; }
    if (ev.type === 'take') { st.gen = null; st.failed = null; toast(`${ev.title} saved: checking it now`); }
    if (ev.type === 'idle') st.gen = null;
    if (S.view === 'song') { if (ev.type === 'install' || ev.type === 'generate') paintLive(); else VIEWS.song(); }
  });

  function lengthOptions(max, lyrics) {
    const auto = autoDuration(lyrics, max);
    const opts = [['auto', `Fit my lyrics (about ${mins(auto)})`], ['60', '1 minute'], ['120', '2 minutes'], ['180', '3 minutes'], ['240', '4 minutes'], ['300', '5 minutes'], ['360', '6 minutes']].filter(([v]) => v === 'auto' || +v <= max);
    return opts.map(([v, l]) => `<option value="${v}" ${st.form.length === v ? 'selected' : ''}>${l}</option>`).join('');
  }

  function engineCard(s) {
    const p = s.ideal;
    const gpuLine = `<div class="small"><b>${p.device === 'cpu' ? '🖥️ ' : '🎮 '}${esc(p.summary)}</b></div><div class="small muted">${esc(p.why)}</div>`;
    if (st.install || s.installing) {
      return `<div class="card" id="smEngine"><h2>Setting up the song engine</h2>${gpuLine}<div id="smLive" style="margin-top:12px"></div>
        <div class="row" style="margin-top:10px"><button class="btn sm" id="smPause">Pause</button><span class="small muted">You can keep using MusicPilot. If it stops (internet, PC off), it carries on from where it got to.</span></div></div>`;
    }
    if (!s.ready) {
      const parts = Object.entries(s.download.byPart || {}).map(([k, v]) => `<li class="small">${esc(PART[k] || k)}: <b>${gb(v)}</b></li>`).join('');
      const err = st.installError ? `<div class="note" style="margin:10px 0"><b>${esc(st.installError.message)}</b>${st.installError.detail ? `<details class="small muted" style="margin-top:6px"><summary>Details for Claude</summary><pre style="white-space:pre-wrap">${esc(st.installError.detail)}</pre></details>` : ''}</div>` : '';
      return `<div class="card" id="smEngine"><h2>One-time set-up</h2>${gpuLine}
        <p class="small" style="margin:10px 0 6px">MusicPilot downloads its free song engine once, into its own folder. No terminal, nothing to install yourself, no accounts. About <b>${gb(s.download.download)}</b> to download${s.free ? ` (you have ${gb(s.free)} free)` : ''}:</p>
        <ul class="clean" style="margin:0 0 10px">${parts}</ul>${err}
        <button class="btn pri" id="smInstall">${st.installError ? 'Try again' : '⬇ Set up the song engine'}</button></div>`;
    }
    const up = s.upgradePending ? `<div class="note info" style="margin-top:10px">Your graphics card can use bigger, better models (${gb(s.download.download)}). ${st.installError ? esc(st.installError.message) + ' <button class="btn sm" id="smInstall">Try again</button>' : 'Downloading them in the background; until then songs use the models already here.'}</div>` : '';
    return `<div class="card" id="smEngine"><div class="row between wrap"><div><h2 style="margin:0 0 6px">Song engine ready ✓</h2>${gpuLine}</div>
      <span class="chip">ACE-Step 1.5 · free · runs on this PC</span></div>${p.device === 'cpu' ? '<div class="note" style="margin-top:10px">No usable graphics card was found, so songs are made on the processor. It works, but a 2-minute song can take half an hour or more.</div>' : ''}${up}</div>`;
  }

  function paintLive() {
    const el = $('#smLive');
    if (el) {
      const i = st.install || {};
      if (i.phase === 'download') {
        const pct = i.total ? 100 * i.done / i.total : 0;
        el.innerHTML = `<div class="row between small"><b>Downloading ${esc(i.label || '')}</b><span>${gb(i.done || 0)} of ${gb(i.total || 0)} · ${pct.toFixed(0)}%</span></div><div class="progress" style="margin:6px 0"><i style="width:${pct.toFixed(1)}%"></i></div>
          <div class="small muted">${i.speed ? (i.speed / 1e6).toFixed(1) + ' MB/s' : 'Starting…'}${i.eta ? ' · about ' + mins(i.eta) + ' left' : ''} · file ${i.filesDone || 0} of ${i.files || 0}</div>`;
      } else if (i.phase) el.innerHTML = `<div class="small"><b>${esc(i.label || 'Working')}…</b></div><div class="progress" style="margin:6px 0"><i class="indet" style="width:100%;opacity:.55"></i></div>`;
      else el.innerHTML = '<div class="small muted">Starting…</div>';
    }
    const g = $('#smGenLive');
    if (g && st.gen) {
      const pct = Math.max(2, Math.min(100, 100 * (st.gen.p || 0)));
      g.innerHTML = `<div class="row between small"><b>${esc(st.gen.message || STAGE[st.gen.stage] || 'Working')}</b><span>${pct.toFixed(0)}%</span></div><div class="progress" style="margin:6px 0"><i style="width:${pct}%"></i></div>`;
    }
  }

  function takeRows(takes) {
    if (!takes.length) return '<p class="small muted">Your takes will appear here. Every take is kept, so you can compare versions.</p>';
    const groups = {}; for (const t of takes) (groups[t.title] = groups[t.title] || []).push(t);
    return Object.entries(groups).map(([title, ts]) => `<div style="margin:14px 0 4px" class="row between wrap"><b>${esc(title)}</b><button class="btn sm" data-again="${esc(ts[0].sidecar)}" ${st.status && st.status.ready ? '' : 'disabled'}>🎲 Make another version</button></div>
      <table>${ts.sort((a, b) => b.take - a.take).map((t) => `<tr><td style="width:70px" class="b small">Take ${t.take}</td>
        <td class="small">${esc(t.style || '')}<div class="dim">${t.instrumental ? 'Instrumental' : 'Your lyrics'} · seed ${t.seed} · ${mins(t.settings && t.settings.duration)} · made in ${mins(t.timing && t.timing.seconds)} on the ${t.settings && t.settings.device === 'cuda' ? 'graphics card' : 'processor'}${t.settings && t.settings.fp32Fallback ? ' (safe mode)' : ''}</div></td>
        <td class="small" style="width:220px">${t.library ? `${esc(STATUS[t.library.status] || t.library.status)}${t.library.status === 'processing' && t.library.step ? `<div class="dim">${esc(t.library.step)}</div>` : ''}${t.library.error ? `<div style="color:var(--bad)">${esc(t.library.error)}</div>` : ''}` : '<span class="dim">Not sent to the library</span>'}</td>
        <td style="width:250px;text-align:right">${t.exists ? `<button class="btn sm" data-tplay="${esc(t.file)}" data-ttitle="${esc(t.songTitle)}">▶</button> <button class="btn sm" data-tshow="${esc(t.file)}">Show file</button>` : '<span class="small dim">file moved</span>'}
          ${t.library && t.library.status === 'done' && t.library.songId ? ` <button class="btn sm" data-topen="${esc(t.library.songId)}">Open</button>` : ''}</td></tr>`).join('')}</table>`).join('');
  }

  VIEWS.song = async () => {
    const view = $('#view');
    if (!$('#smForm')) view.innerHTML = '<h1>Make a song</h1><p class="sub">Checking your graphics card…</p>';
    let s;
    try { s = await SM.status(); } catch (e) { view.innerHTML = `<h1>Make a song</h1><div class="note">${esc(e.message)}</div>`; return; }
    if (S.view !== 'song') return;
    st.status = s;
    if (!s.library) { view.innerHTML = '<h1>Make a song</h1><div class="empty"><p>Load your MusicPilot library first, so new songs have somewhere to go.</p><button class="btn pri" data-go="library">Open the Music Library</button></div>'; return; }
    // first visit: start the one-time download straight away; after a GPU upgrade: fetch the bigger models in the background
    if (!s.installing && !st.install && !st.installError && (!s.ready || s.upgradePending) && !st.autoStarted) {
      st.autoStarted = true; SM.install(); st.install = { phase: 'download', label: '', done: 0, total: s.download.download };
      return VIEWS.song();
    }
    const takes = await SM.takes();
    const f = st.form; const max = (s.usable || s.ideal).maxDuration;
    view.innerHTML = `<h1>Make a song</h1><p class="sub">Your own song generator, free on this PC. It sings <b>only the lyrics you paste</b> (leave them empty for an instrumental). Each take lands in your library and is checked, fixed and given videos automatically. Nothing is uploaded.</p>
    ${engineCard(s)}
    <div class="grid" style="grid-template-columns:1.25fr 1fr;margin-top:16px">
      <div class="card" id="smForm"><h2>Your song</h2>
        <label class="small muted b">Title</label><input id="smTitle" style="width:100%;margin:4px 0 12px" placeholder="e.g. Dusty Road Home" value="${esc(f.title)}">
        <label class="small muted b">Style</label><input id="smStyle" style="width:100%;margin:4px 0 6px" placeholder="e.g. upbeat country, male vocals" value="${esc(f.style)}">
        <div class="row wrap" style="gap:6px;margin-bottom:12px">${['upbeat country, male vocals', 'heartfelt piano ballad, female vocals', '80s synth-pop, driving drums', 'acoustic folk, warm guitar', 'chill lo-fi hip hop'].map((x) => `<button class="chip" data-style="${esc(x)}" style="cursor:pointer">${esc(x)}</button>`).join('')}</div>
        <label class="small muted b">Lyrics (yours, sung exactly as written)</label>
        <textarea id="smLyrics" style="min-height:240px;margin:4px 0 4px" placeholder="Paste your lyrics here. Section lines like [Verse], [Chorus], [Bridge] help.\n\nLeave this empty to make an instrumental: MusicPilot never writes lyrics for you.">${esc(f.lyrics)}</textarea>
        <div class="small muted" id="smLyrNote" style="margin-bottom:12px"></div>
        <div class="row wrap"><label class="small muted b">Length</label><select id="smLen">${lengthOptions(max, f.lyrics)}</select>
          <label class="small muted b">Sung in</label><select id="smLang">${[['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese']].map(([v, l]) => `<option value="${v}" ${f.language === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="row" style="margin-top:16px"><button class="btn pri" id="smGo" ${s.ready && !s.busy ? '' : 'disabled'}>🎵 Generate</button><span class="small muted" id="smGoNote">${!s.ready ? 'Ready once the one-time set-up finishes.' : s.busy ? 'Busy with a take…' : ''}</span></div>
      </div>
      <div class="grid" style="align-content:start">
        <div class="card"><h2>Now making</h2>${st.gen || s.busy ? `<div class="small"><b>${esc((s.current && s.current.title) || '')}</b></div><div id="smGenLive" style="margin-top:8px"><div class="small muted">Starting the song engine (the first take after opening MusicPilot takes a minute or two longer)…</div></div>` : '<p class="small muted">Nothing right now.</p>'}
          ${s.queued.length ? `<div class="small muted">Next: ${s.queued.map((q) => esc(q.title)).join(', ')}</div>` : ''}
          ${st.failed ? `<div class="note" style="margin-top:8px"><b>${esc(st.failed.message)}</b>${st.failed.detail ? `<details class="small muted" style="margin-top:6px"><summary>Details for Claude</summary><pre style="white-space:pre-wrap">${esc(st.failed.detail)}</pre></details>` : ''}</div>` : ''}
          ${st.warn.length ? st.warn.map((w) => `<div class="note info small" style="margin-top:8px">${esc(w)}</div>`).join('') : ''}</div>
        <div class="card"><h2>Where songs go</h2><p class="small">New files in <b>${esc(s.genDir || '')}</b>, next to a .json and a .txt with the lyrics, style, seed and settings. Tagged artist <b>wilbous</b> and “AI-generated by MusicPilot (ACE-Step 1.5)”. Nothing is ever overwritten.</p>
          <p class="small muted" style="margin:0">Licence: ${esc(s.licence)}</p></div>
      </div>
    </div>
    <div class="card" style="margin-top:16px"><h2>Your takes</h2>${takeRows(takes)}</div>`;
    paintLive();
    const save = () => { f.title = $('#smTitle').value; f.style = $('#smStyle').value; f.lyrics = $('#smLyrics').value; f.length = $('#smLen').value; f.language = $('#smLang').value; };
    const lyrNote = () => { const l = $('#smLyrics').value.trim(); $('#smLyrNote').textContent = l ? `${l.split('\n').filter((x) => x.trim()).length} lines` : 'No lyrics: this will be an instrumental.'; };
    ['smTitle', 'smStyle', 'smLang'].forEach((id) => $('#' + id).oninput = save);
    $('#smLyrics').oninput = () => { save(); lyrNote(); const sel = $('#smLen'); const v = sel.value; sel.innerHTML = lengthOptions(max, f.lyrics); sel.value = v; };
    $('#smLen').onchange = save; lyrNote();
    $$('[data-style]').forEach((b) => b.onclick = () => { $('#smStyle').value = b.dataset.style; save(); });
    if ($('#smInstall')) $('#smInstall').onclick = () => { st.installError = null; st.install = { phase: 'download', done: 0, total: s.download.download }; SM.install(); VIEWS.song(); };
    if ($('#smPause')) $('#smPause').onclick = () => { SM.cancel(); toast('Paused: press Try again to carry on'); };
    $('#smGo').onclick = async () => {
      save();
      if (!f.style.trim() && !f.lyrics.trim()) return toast('Type a style or paste your lyrics first');
      const r = await SM.generate({ title: f.title, style: f.style, lyrics: f.lyrics, language: f.lyrics.trim() ? f.language : 'unknown', duration: f.length === 'auto' ? null : +f.length });
      if (!r.ok) return toast(r.error);
      st.failed = null; st.gen = { stage: 'load', p: 0, message: 'Starting the song engine' }; toast(`Making "${r.title}"…`); VIEWS.song();
    };
    $$('[data-again]').forEach((b) => b.onclick = async () => { const r = await SM.another(b.dataset.again); if (!r.ok) return toast(r.error); st.failed = null; st.gen = { stage: 'load', p: 0 }; toast('Making another version (new seed)…'); VIEWS.song(); });
    $$('[data-tplay]').forEach((b) => b.onclick = () => { audio.src = url(b.dataset.tplay); audio.dataset.src = b.dataset.tplay; S.playing = null; $('#npTitle').textContent = b.dataset.ttitle; $('#npArtist').textContent = 'wilbous · made with MusicPilot'; audio.play().catch((e) => toast('Could not play: ' + e.message)); });
    $$('[data-tshow]').forEach((b) => b.onclick = () => window.mp.show(b.dataset.tshow));
    $$('[data-topen]').forEach((b) => b.onclick = async () => { S.lib = (await window.mp.load()) || S.lib; go('reports', b.dataset.topen); });
  };
  // keep the takes' library status fresh while the page is open
  setInterval(() => { if (S.view === 'song' && !document.activeElement.matches('input,textarea,select')) { if (!st.install) VIEWS.song(); } }, 8000);
})();
