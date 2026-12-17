// MusicPilot AI — "Fix Songs": one click fixes the measurable problems in a song, inside MusicPilot.
// The original file is never changed: fixed copies (WAV for distributors + tagged MP3 + 3000x3000 cover) go in a
// "MusicPilot fixed" folder, and every fix is re-measured and reported in plain English.
(function () {
  const D = window.mp.doctor;
  const st = (S.doc = S.doc || { checks: {}, results: {}, folder: null, folderFiles: [], busy: false });
  const keyOf = (f) => String(f || '').toLowerCase();
  const libSongs = () => (S.lib && S.lib.report || []).filter((r) => r.device_path);

  function issueList(c, { showInfo = true } = {}) {
    const items = c.issues.filter((i) => showInfo || !i.info);
    if (!items.length) return '<div class="small" style="color:var(--good)">✓ Nothing to fix: every check passed.</div>';
    return `<ul class="clean" style="margin:6px 0 0;padding:0;list-style:none">${items.map((i) => {
      const [mark, col, lab] = i.auto ? ['●', 'var(--warn)', 'Fix it does this'] : i.info ? ['ℹ', 'var(--info)', 'Just so you know'] : ['○', 'var(--muted)', 'Up to you'];
      return `<li style="margin:7px 0"><span style="color:${col}">${mark}</span> <b class="small">${esc(i.text)}</b> <span class="chip" style="border-color:${col};color:${col};font-size:11px">${lab}</span>${i.detail ? `<div class="small muted" style="margin-left:16px">${esc(i.detail)}</div>` : ''}</li>`;
    }).join('')}</ul>`;
  }
  function resultBlock(res) {
    if (!res) return '';
    const head = res.already ? `<div class="note ok"><b>Fixed earlier ✓</b> (${esc(new Date(res.fixed).toLocaleString('en-GB'))}). Use Fix it to make a fresh copy.</div>` : res.skipped ? '<div class="note ok"><b>Nothing to fix.</b> Every check passed, so no new files were made.</div>'
      : res.ok ? '<div class="note ok"><b>Fixed ✓</b> New files made. Your original is untouched.</div>'
        : `<div class="note"><b>Not fixed.</b> ${esc((res.lines || [])[0] || '')}</div>`;
    const lines = res.skipped || !res.ok ? [] : res.lines || [];   // (fixed-earlier results show their lines too)
    return `${head}${lines.length ? `<h3 style="margin:12px 0 4px">Before → after</h3><ul class="clean good" style="margin:0">${lines.map((l) => `<li class="small">${esc(l)}</li>`).join('')}</ul>` : ''}
      ${(res.needsYou || []).length ? `<h3 style="margin:12px 0 4px">Still needs you</h3><ul class="clean fixl" style="margin:0">${res.needsYou.map((l) => `<li class="small">${esc(l)}</li>`).join('')}</ul>` : ''}
      ${res.ok && !res.skipped && res.files && res.files.wav ? `<div class="row wrap" style="margin-top:10px;gap:8px"><button class="btn sm" data-showfile="${esc(res.files.wav)}">Show fixed files</button><button class="btn sm" data-openfile="${esc(res.files.report)}">Open fix report</button><button class="btn sm" data-playfile="${esc(res.files.wav)}">▶ Play fixed version</button></div>` : ''}`;
  }
  function bindResultButtons(root) {
    $$('[data-showfile]', root).forEach((b) => b.onclick = () => window.mp.show(b.dataset.showfile));
    $$('[data-openfile]', root).forEach((b) => b.onclick = () => window.mp.open(b.dataset.openfile));
    $$('[data-playfile]', root).forEach((b) => b.onclick = () => {
      audio.src = url(b.dataset.playfile); audio.dataset.src = b.dataset.playfile; S.playing = null;
      $('#npTitle').textContent = b.dataset.playfile.split(/[\\/]/).pop(); $('#npArtist').textContent = 'fixed version';
      audio.play().catch((e) => toast('Could not play: ' + e.message));
    });
  }

  async function runFix(file, songId, onDone) {
    const out = await D.fix(file, songId || null);
    if (!out.ok) { st.results[keyOf(file)] = { ok: false, lines: [out.error] }; onDone && onDone(); return st.results[keyOf(file)]; }
    st.results[keyOf(file)] = out.result; if (out.result.after) st.checks[keyOf(file)] = null;
    onDone && onDone(); return out.result;
  }

  // ---------- per-song card on the Quality Reports page ----------
  async function healthCard(r) {
    const wave = $('#wave'); if (!wave || $('#healthCard')) return;
    const card = document.createElement('div'); card.className = 'card'; card.id = 'healthCard'; card.style.marginBottom = '16px';
    wave.parentNode.insertBefore(card, wave);
    const head = (btn) => `<div class="row between wrap" style="gap:8px"><div><h3 style="margin:0">🩺 Song health</h3><div class="small muted">Measured problems a distributor or Spotify would care about. Fix it makes new files; your original is never changed.</div></div>${btn}</div>`;
    if (!r.device_path) { card.innerHTML = head('') + '<p class="small muted">The original audio file for this song wasn\'t found.</p>'; return; }
    const exists = await window.mp.exists(r.device_path);
    if (!exists) { card.innerHTML = head('') + `<p class="small muted">The original file has moved or been deleted:<br>${esc(r.device_path)}</p>`; return; }
    const last = st.results[keyOf(r.device_path)] || await D.last(r.id);
    card.innerHTML = head('<button class="btn pri" id="hcFix" disabled>Checking…</button>') + '<div id="hcBody" class="small muted" style="margin-top:8px">Measuring the song (a few seconds)…</div>';
    const c = st.checks[keyOf(r.device_path)] || (await D.check(r.device_path, r.id));
    if (!document.body.contains(card)) return;
    if (!c.ok && !c.issues) { $('#hcBody').innerHTML = `<span style="color:var(--bad)">Couldn't check this song: ${esc(c.error)}</span>`; $('#hcFix').textContent = 'Fix it'; return; }
    const rep = c.report || c; st.checks[keyOf(r.device_path)] = rep;
    const draw = (res) => {
      const n = rep.fixable, done = res && res.ok && !res.skipped;
      $('#hcFix').disabled = !n; $('#hcFix').className = done ? 'btn' : 'btn pri';
      $('#hcFix').textContent = !n ? '✓ Nothing to fix' : done ? '🩺 Fix again (makes a new copy)' : `🩺 Fix it (${n} problem${n > 1 ? 's' : ''})`;
      $('#hcBody').innerHTML = `<div class="row wrap" style="gap:8px;margin-bottom:4px"><span class="chip">${rep.loudness.lufs.toFixed(1)} LUFS</span><span class="chip">peak ${rep.loudness.tp.toFixed(1)} dBTP</span><span class="chip">${esc(rep.info.codec.toUpperCase())} ${rep.info.sampleRate} Hz${rep.info.bits ? ' ' + rep.info.bits + '-bit' : ''}</span><span class="chip">${rep.info.channels === 1 ? 'mono' : 'stereo'}</span></div>`
        + (res && res.ok && !res.skipped ? '<div class="small muted" style="margin-top:6px">These are the <b>original</b> file\'s problems (it is never changed). The fixed copy has them sorted: see below.</div>' : '')
        + issueList(rep) + (res ? `<div style="margin-top:14px">${resultBlock(res)}</div>` : '');
      bindResultButtons(card);
    };
    draw(last && last.lines ? last : null);
    $('#hcFix').onclick = async () => {
      const b = $('#hcFix'); b.disabled = true; b.textContent = 'Fixing… (about 30 s)';
      const res = await runFix(r.device_path, r.id);
      if (!document.body.contains(card)) return;
      toast(res.ok ? (res.skipped ? 'Nothing needed fixing' : 'Fixed ✓ new files saved') : 'Could not fix: ' + (res.lines || [''])[0]);
      draw(res);
    };
  }
  const _reports = VIEWS.reports;   // wraps the existing page: adds the Song health card above the waveform
  VIEWS.reports = () => {
    if (!libSongs().length && !(S.lib && S.lib.report.length)) return emptyView('Quality Reports');
    _reports(); const r = song(S.song); if (r) healthCard(r).catch((e) => { const b = $('#hcBody'); if (b) b.textContent = 'Could not check: ' + e.message; });
  };

  // ---------- the Fix Songs page ----------
  function row(file, name, songId, i) {
    const k = keyOf(file), c = st.checks[k], res = st.results[k];
    const status = res ? (res.already ? '<span style="color:var(--good)">✓ fixed earlier</span>' : res.skipped ? '<span style="color:var(--good)">✓ nothing to fix</span>' : res.ok ? '<span style="color:var(--good)">✓ fixed</span>' : `<span style="color:var(--bad)">not fixed</span>`)
      : c ? (c.fixable ? `<span style="color:var(--warn)">${c.fixable} to fix</span>` : '<span style="color:var(--good)">✓ all good</span>') : '<span class="dim">not checked</span>';
    const summary = res && res.ok && !res.skipped ? res.lines.slice(0, 2).join(' · ') : c ? c.issues.filter((x) => x.auto).map((x) => x.text).slice(0, 2).join(' · ') : '';
    return `<tr data-i="${i}"><td><div class="b small">${esc(name)}</div><div class="small muted" style="max-width:520px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(summary || file)}</div></td>
      <td class="small" id="dst${i}">${status}</td><td style="width:290px;text-align:right;white-space:nowrap"><button class="btn sm" data-dchk="${i}">Check</button> <button class="btn sm pri" data-dfix="${i}">🩺 Fix it</button> ${res || c ? `<button class="btn sm" data-dmore="${i}">Details</button>` : ''}</td></tr>`;
  }
  function list() {
    if (st.mode === 'folder') return st.folderFiles.map((f) => ({ file: f.path, name: f.name, songId: null }));
    return libSongs().map((r) => ({ file: r.device_path, name: r.title, songId: r.id }));
  }

  VIEWS.fix = async () => {
    st.mode = st.mode || (libSongs().length ? 'library' : 'folder');
    const items = list();
    let ap = {}; try { if (S.lib && S.lib.root) ap = (await window.mp.ap.overview()).settings || {}; } catch { }
    const app = await window.mp.app.settings();
    const artist = ap.artistName || app.artistName || 'wilbous';
    $('#view').innerHTML = `<h1>Fix Songs</h1>
    <p class="sub">One click fixes what can be measured: loudness (−14 LUFS), peaks (−1 dBTP), clipping, silence at the start or end, abrupt starts and endings, DC offset, mono or lopsided stereo, format (WAV 44.1 kHz 16-bit + MP3 320k), tags and cover size. It doesn't judge the music itself.</p>
    <div class="note ok" style="margin-bottom:16px"><b>Your originals are never changed.</b> Fixed copies go in a <b>MusicPilot fixed</b> folder${st.mode === 'library' ? ' inside each song\'s folder' : ' inside the folder you chose'}, with a before/after report. If a fix would make any number worse, it's thrown away.</div>
    <div class="row wrap between" style="margin-bottom:12px;gap:10px">
      <div class="row wrap" style="gap:8px">${libSongs().length ? `<button class="btn ${st.mode === 'library' ? 'pri' : ''}" id="dmLib">My library (${libSongs().length})</button>` : ''}<button class="btn ${st.mode === 'folder' ? 'pri' : ''}" id="dmFolder">${st.folder && st.mode === 'folder' ? '📁 ' + esc(st.folder.split(/[\\/]/).pop()) + ' (' + st.folderFiles.length + ')' : '📁 Choose a folder…'}</button></div>
      <div class="row wrap" style="gap:8px"><label class="small b">Artist name for tags <input id="dArtist" value="${esc(artist)}" style="width:140px;margin-left:6px"></label>
        <button class="btn" id="dChkAll" ${items.length ? '' : 'disabled'}>Check all</button><button class="btn pri" id="dFixAll" ${items.length ? '' : 'disabled'}>⚡ Fix all (${items.length})</button></div>
    </div>
    <div id="dProg" class="hide" style="margin-bottom:12px"><div class="progress"><i id="dBar" style="width:0"></i></div><div class="small muted" id="dStat" style="margin-top:6px"></div></div>
    <div class="card" style="padding:6px 8px">${items.length ? `<table><thead><tr><th>Song</th><th>Status</th><th></th></tr></thead><tbody id="dBody">${items.map((x, i) => row(x.file, x.name, x.songId, i)).join('')}</tbody></table>`
      : `<div class="empty" style="padding:30px">${st.mode === 'folder' ? (st.folder ? 'No songs found in that folder.' : 'Choose a folder of songs (MP3, WAV, FLAC…) to check and fix.') : 'No songs in your library yet.'}</div>`}</div>
    <div id="dDetail" style="margin-top:16px"></div>
    <p class="small dim" style="margin-top:14px">The artist name is only written into songs that look like yours (made with Suno, or already tagged with your name). Other people's songs keep their own artist tag.</p>`;
    if ($('#dmLib')) $('#dmLib').onclick = () => { st.mode = 'library'; VIEWS.fix(); };
    $('#dmFolder').onclick = async () => {
      if (st.mode !== 'folder' || !st.folder) { const d = await D.pickFolder(); if (!d) { if (!st.folder) return; } else { st.folder = d; st.folderFiles = await D.folder(d); } }
      else { const d = await D.pickFolder(); if (d) { st.folder = d; st.folderFiles = await D.folder(d); } }
      st.mode = 'folder'; VIEWS.fix();
    };
    $('#dArtist').onchange = async (e) => { const v = e.target.value.trim() || 'wilbous'; await window.mp.app.settings({ artistName: v }); if (S.lib && S.lib.root) await window.mp.ap.settings({ artistName: v }); toast('Artist name saved'); };
    const redrawRow = (i) => { const tr = $(`#dBody tr[data-i="${i}"]`); if (!tr) return; const x = items[i]; tr.outerHTML = row(x.file, x.name, x.songId, i); bindRows(); };
    const showDetail = (i) => {
      const x = items[i], k = keyOf(x.file), c = st.checks[k], res = st.results[k];
      $('#dDetail').innerHTML = `<div class="card"><div class="row between"><h2 style="margin:0">${esc(x.name)}</h2><span class="small muted">${esc(x.file)}</span></div>
        ${res ? `<div style="margin-top:10px">${resultBlock(res)}</div>` : ''}${c ? `<h3 style="margin:14px 0 0">What was measured</h3>${issueList(c)}` : ''}</div>`;
      bindResultButtons($('#dDetail')); $('#dDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    const doCheck = async (i) => {
      const x = items[i]; $('#dst' + i).innerHTML = 'checking…';
      const out = await D.check(x.file, x.songId);
      if (out.ok) st.checks[keyOf(x.file)] = out.report; else st.results[keyOf(x.file)] = { ok: false, lines: [out.error] };
      redrawRow(i);
    };
    const doFix = async (i) => { const x = items[i]; $('#dst' + i).innerHTML = 'fixing… (about 30 s)'; const res = await runFix(x.file, x.songId); redrawRow(i); return res; };
    function bindRows() {
      $$('[data-dchk]').forEach((b) => b.onclick = () => { if (st.busy) return toast('Wait for the current job to finish'); doCheck(+b.dataset.dchk); });
      $$('[data-dfix]').forEach((b) => b.onclick = async () => { if (st.busy) return toast('Wait for the current job to finish'); st.busy = true; try { const r = await doFix(+b.dataset.dfix); showDetail(+b.dataset.dfix); toast(r.ok ? (r.skipped ? 'Nothing needed fixing' : 'Fixed ✓') : 'Not fixed'); } finally { st.busy = false; } });
      $$('[data-dmore]').forEach((b) => b.onclick = () => showDetail(+b.dataset.dmore));
    }
    bindRows();
    const runAll = async (kind) => {
      if (st.busy) return toast('Already working…'); st.busy = true; $('#dProg').classList.remove('hide');
      let fixed = 0, fine = 0, failed = 0, already = 0;
      try {
        for (let i = 0; i < items.length; i++) {
          if (!document.body.contains($('#dProg'))) break;   // left the page: stop after the current song
          $('#dStat').textContent = `${kind === 'fix' ? 'Fixing' : 'Checking'} ${i + 1} of ${items.length}: ${items[i].name}`; $('#dBar').style.width = (100 * i / items.length) + '%';
          if (kind === 'check') { await doCheck(i); continue; }
          const prev = await D.already(items[i].file, items[i].songId);
          if (prev) { st.results[keyOf(items[i].file)] = prev; already++; redrawRow(i); continue; }
          const r = await doFix(i); if (!r.ok) failed++; else if (r.skipped) fine++; else fixed++;
        }
        if ($('#dBar')) { $('#dBar').style.width = '100%'; $('#dStat').textContent = kind === 'fix' ? `Done: ${fixed} fixed, ${fine} already fine${already ? `, ${already} fixed earlier (skipped)` : ''}${failed ? `, ${failed} couldn't be fixed (see Details)` : ''}. Originals untouched.` : 'Check finished.'; }
        if (kind === 'fix') toast(`Fix all finished: ${fixed} fixed, ${fine} already fine`);
      } finally { st.busy = false; }
    };
    $('#dChkAll').onclick = () => runAll('check');
    $('#dFixAll').onclick = () => runAll('fix');
  };

  // ---------- empty-library guard for views that need a song ----------
  function emptyView(name) { $('#view').innerHTML = `<div class="empty"><h1>${esc(name)}</h1><p>No songs in your library yet. Songs appear here once MusicPilot has found and processed them.</p><button class="btn pri" data-go="fix">🩺 Fix songs in a folder instead</button></div>`; }
  for (const v of ['lyrics', 'studio', 'release', 'social']) {
    const orig = VIEWS[v];
    VIEWS[v] = (...a) => (S.lib && S.lib.report && S.lib.report.length ? orig(...a) : emptyView({ lyrics: 'Lyric Sync Editor', studio: 'Video Studio', release: 'Spotify Release', social: 'Social Export Centre' }[v]));
  }
  // Spotify Release with songs but none prepared yet
  const _rel = VIEWS.release;
  VIEWS.release = async (...a) => {
    if (S.lib && S.lib.report.length && !S.lib.report.some((r) => (r.files || []).some((f) => /release[\\/]metadata\.json$/.test(f.rel)))) { $('#view').innerHTML = '<div class="empty"><h1>Spotify Release</h1><p>No release packs prepared yet. MusicPilot makes one for each new song automatically.</p></div>'; return; }
    return _rel(...a);
  };

  // ---------- library page: a "Fix all" shortcut ----------
  const _lib = VIEWS.library;
  VIEWS.library = () => {
    _lib();
    const bar = $('#sortSel') && $('#sortSel').parentNode;
    if (bar && !$('#libFixAll')) { const b = document.createElement('button'); b.className = 'btn pri'; b.id = 'libFixAll'; b.textContent = '🩺 Fix all songs'; b.onclick = () => { st.mode = 'library'; go('fix'); }; bar.appendChild(b); }
  };
})();
