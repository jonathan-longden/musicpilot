// MusicPilot AI — AUTOPILOT, Accounts & Settings, RouteNote guided submission, release calendar.
const KIND = { release_day: 'Release day', routenote: 'Submit to RouteNote', yt_full: 'YouTube lyric video', yt_short_15: 'YouTube Short (15 s)', yt_short_30: 'YouTube Short (30 s)', tiktok_15: 'TikTok clip (15 s)', tiktok_30: 'TikTok clip (30 s)', tiktok_30b: 'TikTok clip (release day)' };
const STATUS = { scheduled: ['Scheduled', 't-work'], running: ['Uploading…', 't-work'], retry: ['Will retry', 't-fix'], waiting: ['Waiting', 't-fix'], needs_you: ['Needs you', 't-fix'], checking: ['Checking', 't-work'], done: ['Done', 't-ready'], failed: ['Failed', 't-not'], skipped: ['Skipped', 't-keep'] };
const when = (iso) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const userPath = (id) => dataPath('user', id + '.json');
async function saveUser(r) { await window.mp.writeJSON(userPath(r.id), r.userState); }
window.mp.ap.onChange(async (_e, what) => {
  if (what === 'library') { await reloadLibrary(); if (['dashboard', 'library'].includes(S.view)) VIEWS[S.view](); }
  if (S.view === 'autopilot') VIEWS.autopilot(true);
});

/* ================= AUTOPILOT ================= */
VIEWS.autopilot = async (quiet) => {
  const o = await window.mp.ap.overview(); const s = o.settings; const acct = await window.mp.acct.status();
  const pl = o.plan; const mainScroll = $('main').scrollTop;
  const needs = pl.filter((i) => ['needs_you', 'failed'].includes(i.status));
  const upcoming = pl.filter((i) => !['done', 'skipped'].includes(i.status) && i.kind !== 'release_day').slice(0, 40);
  const releases = pl.filter((i) => i.kind === 'release_day');
  const elig = o.songs.filter((x) => x.eligibility.ok), blocked = o.songs.filter((x) => !x.eligibility.ok && x.tier === 'Release-ready');
  const ready = o.songs.filter((x) => x.toPost);
  $('#view').innerHTML = `
  <div class="row between"><div><h1>AUTOPILOT</h1><p class="sub" style="margin-bottom:12px">Your personal label. Switch it on once: it plans releases, uploads videos and Shorts, sends TikTok clips and keeps the history. Nothing goes out until you approve the song, or it passes the release checks below.</p></div>
    <label class="row" style="gap:10px;cursor:pointer;flex:none"><span class="b">${s.enabled ? 'ON' : 'OFF'}</span><span class="switch ${s.enabled ? 'on' : ''}" id="apSwitch"><i></i></span></label></div>
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card stat"><div class="v">${elig.length}</div><div class="l">Songs cleared for release</div></div>
    <div class="card stat"><div class="v">${releases.filter((r) => new Date(r.due) > new Date()).length}</div><div class="l">Releases scheduled</div></div>
    <div class="card stat"><div class="v">${pl.filter((i) => ['scheduled', 'retry', 'waiting'].includes(i.status) && i.kind !== 'release_day').length}</div><div class="l">Posts queued</div></div>
    <div class="card stat"><div class="v" style="color:${needs.length ? 'var(--warn)' : 'inherit'}">${needs.length}</div><div class="l">Need you</div></div>
  </div>
  <div class="grid" style="grid-template-columns:1.5fr 1fr;align-items:start">
   <div class="grid" style="gap:16px">
    ${needs.length ? `<div class="card" style="border-color:#fbbf2466"><h2>Needs you</h2>${needs.map((i) => `<div class="check"><span class="statusdot" style="background:${i.status === 'failed' ? 'var(--bad)' : 'var(--warn)'};margin-top:7px"></span><div class="grow small"><b>${esc(i.title)}</b> · ${esc(KIND[i.kind] || i.kind)}<div class="muted">${esc(i.status === 'failed' ? i.error : i.note || i.error || '')}</div></div>
      <div class="row wrap" style="gap:6px;max-width:300px;justify-content:flex-end">${i.manual ? `<button class="btn sm pri" data-yt-hand="${esc(i.id)}">Open YouTube + show file</button><button class="btn sm" data-yt-title="${esc(i.id)}">Copy title</button><button class="btn sm" data-yt-desc="${esc(i.id)}">Copy description</button>` : ''}${i.result?.studio ? `<button class="btn sm" data-url="${esc(i.result.studio)}">Open in YouTube Studio</button>` : ''}${i.kind === 'routenote' ? `<button class="btn sm pri" data-rn="${esc(i.songId)}">Start RouteNote steps</button>` : ''}${i.status === 'failed' ? `<button class="btn sm" data-retry="${esc(i.id)}">Retry</button>` : ''}<button class="btn sm" data-done="${esc(i.id)}">Mark done</button></div></div>`).join('')}</div>` : ''}
    ${ready.length ? `<div class="card" id="readyCard"><h2>Ready to post</h2><p class="small muted" style="margin-top:-6px">These videos are finished. Approve a song once and its videos go straight out, without waiting for the calendar.</p>
      ${ready.map((x) => `<div class="check"><div class="grow small"><b>${esc(x.title)}</b><div class="muted">${x.toPost.map((k) => esc(KIND[k])).join(' · ')}</div></div><div class="row" style="gap:6px;flex:none"><button class="btn sm" data-open-song="${esc(x.id)}">Watch first</button><button class="btn sm pri" data-post="${esc(x.id)}">Approve &amp; post now</button></div></div>`).join('')}</div>` : ''}
    <div class="card"><div class="row between"><h2>Schedule</h2><div class="row"><button class="btn sm" id="apPlan">Plan eligible songs</button><button class="btn sm" id="apRun">Run due items now</button></div></div>
      ${upcoming.length ? `<table>${upcoming.map((i) => { const st = STATUS[i.status] || [i.status, 't-work']; return `<tr><td class="small" style="width:150px">${when(i.due)}</td><td><div class="b small">${esc(i.title)}</div><div class="small muted">${esc(KIND[i.kind] || i.kind)}${i.progress && i.status === 'running' ? ` · ${Math.round(i.progress * 100)}%` : ''}${i.error && i.status !== 'needs_you' ? ` · ${esc(i.error)}` : ''}</div></td><td style="width:110px"><span class="pill ${st[1]}">${st[0]}</span></td><td style="width:70px">${['scheduled', 'waiting', 'retry'].includes(i.status) ? `<button class="btn sm" data-skip="${esc(i.id)}" title="Skip this post">Skip</button>` : ''}</td></tr>`; }).join('')}</table>` : '<p class="muted">Nothing queued yet. Press <b>Plan eligible songs</b>: only songs that pass every release check get scheduled.</p>'}</div>
    <div class="card"><h2>Release checks</h2><p class="small muted" style="margin-top:-6px">AUTOPILOT only touches songs that pass all of these. Fix a reason, and the song joins the next plan.</p>
      ${o.songs.filter((x) => x.tier !== 'Not ready').slice(0, 14).map((x) => `<div class="check"><span class="statusdot" style="background:${x.eligibility.ok ? 'var(--good)' : 'var(--warn)'};margin-top:7px"></span><div class="grow small"><b>${esc(x.title)}</b> <span class="muted">· ${x.score != null ? x.score + "/100" : "new, not reviewed"} · ${x.suno_created ? 'made ' + x.suno_created.slice(0, 10) : 'no Suno date'}</span><div class="muted">${x.eligibility.ok ? 'Cleared: ' + esc(x.eligibility.rights.why) : esc(x.eligibility.why.join(' · '))}</div></div><button class="btn sm" data-go-song="${esc(x.id)}">Fix</button></div>`).join('')}</div>
    <div class="card"><h2>Publishing history</h2>${o.history.length ? `<table>${o.history.slice(0, 60).map((h) => `<tr><td class="small muted" style="width:150px">${when(h.at)}</td><td class="small"><b>${esc((o.songs.find((x) => x.id === h.songId) || {}).title || h.songId)}</b> · ${esc(KIND[h.kind] || h.kind)} · ${esc(h.event)}<div class="dim">${esc(h.detail)}</div></td></tr>`).join('')}</table>` : '<p class="muted">Nothing yet. Every upload, retry, failure and setting change is recorded here.</p>'}</div>
   </div>
   <div class="grid" style="gap:16px">
    <div class="card"><h2>Channels</h2>
      ${[['ytFull', 'YouTube lyric videos', acct.youtube.connected], ['ytShorts', 'YouTube Shorts', acct.youtube.connected], ['tiktok', 'TikTok clips', acct.tiktok.connected], ['routenote', 'Spotify via RouteNote (guided)', true]].map(([k, l, c]) => `<label class="check" style="cursor:pointer"><input type="checkbox" data-ch="${k}" ${s.channels[k] ? 'checked' : ''}><span class="small grow"><b>${l}</b><br><span class="${c ? '' : 'muted'}">${c ? (k.startsWith('yt') ? 'Connected: ' + esc(acct.youtube.channel) : k === 'tiktok' ? 'Connected: ' + esc(acct.tiktok.nickname || 'TikTok') : 'No account link needed: guided steps') : 'Not connected: <a href="#" data-go="accounts" style="color:var(--accent)">connect</a>'}</span></span></label>`).join('')}
      <div class="note info" style="margin-top:12px">${s.ytAudited ? 'YouTube: uploads go up a day early and YouTube publishes them on time, even if this PC is off.' : 'YouTube: your Google project is not audited yet, and YouTube permanently locks app uploads from unaudited projects as private. So AUTOPILOT gets each video and its text ready, and you upload it on youtube.com.'}<br><br>${s.tiktokMode === 'inbox' ? 'TikTok: clips go to your TikTok inbox as drafts. Open TikTok and tap Post (you can add a trending sound there).' : 'TikTok: direct posting. Until TikTok audits your app, posts are private (Only you).'}</div></div>
    <div class="card"><h2>Rules</h2><div class="grid" style="gap:10px">
      <label class="check" style="padding:4px 0"><input type="checkbox" id="postAsap" ${s.postAsap ? 'checked' : ''}><span class="small">Keep videos off the calendar: they go out when I press "Approve &amp; post now" (the calendar is then just for Spotify)</span></label>
      <label class="small b">Minimum score<input type="number" id="minScore" min="50" max="100" value="${s.minScore}" style="width:100%;margin-top:4px"></label>
      <label class="check" style="padding:4px 0"><input type="checkbox" id="reqTier" ${s.requireTier ? 'checked' : ''}><span class="small">Only songs with a "Release-ready" verdict (or ones you approve)</span></label>
      <label class="check" style="padding:4px 0"><input type="checkbox" id="reqLyr" ${s.requireLyricsChecked ? 'checked' : ''}><span class="small">Transcribed lyrics must be checked first</span></label>
      <label class="small b">Suno Pro started on<input type="date" id="proStart" value="${esc(s.proStart)}" style="width:100%;margin-top:4px"></label>
      <div class="small dim" style="margin-top:-4px">Songs made before this date are not commercially licensed, and upgrading doesn't change that. Find the date in Suno › Account › Billing.</div>
      <label class="small b">Release every<select id="cadence" style="width:100%;margin-top:4px">${[1, 2, 3, 4, 6].map((w) => `<option value="${w}" ${s.cadenceWeeks == w ? 'selected' : ''}>${w} week${w > 1 ? 's' : ''}</option>`).join('')}</select></label>
      <label class="small b">Post Shorts and clips at<select id="postHour" style="width:100%;margin-top:4px">${[12, 15, 17, 18, 19, 20].map((h) => `<option value="${h}" ${s.postHour == h ? 'selected' : ''}>${h}:00</option>`).join('')}</select></label>
      <label class="small b">TikTok mode<select id="ttMode" style="width:100%;margin-top:4px"><option value="inbox" ${s.tiktokMode === 'inbox' ? 'selected' : ''}>Send to my TikTok inbox (recommended)</option><option value="direct" ${s.tiktokMode === 'direct' ? 'selected' : ''}>Post directly (private until TikTok audits the app)</option></select></label>
      <label class="check" style="padding:4px 0"><input type="checkbox" id="ytAud" ${s.ytAudited ? 'checked' : ''}><span class="small">My Google API project has passed YouTube's audit (enables public and scheduled uploads)</span></label>
      <button class="btn pri" id="saveRules">Save rules</button></div></div>
    <div class="card" id="newSongsCard"><div class="row between"><h2>New songs</h2><button class="btn sm" id="apScan">Check now</button></div>
      <p class="small muted" style="margin-top:-6px">MusicPilot checks your Music and Downloads folders every 5 minutes. For each new song of yours it makes the lyric video, a 30 s and a 15 s Short, artwork and a release pack, on this PC. Nothing is posted until you approve the song.</p>
      <label class="check" style="padding:4px 0"><input type="checkbox" id="autoVid" ${s.autoVideos !== false ? 'checked' : ''}><span class="small">Make videos automatically when a new song arrives</span></label>
      <label class="check" style="padding:4px 0"><input type="checkbox" id="autoFix" ${s.autoFix !== false ? 'checked' : ''}><span class="small">Fix each new song automatically (fixed WAV + MP3 copies; your original is never changed)</span></label>
      <label class="check" style="padding:4px 0"><input type="checkbox" id="autoLyr" ${s.autoLyrics !== false ? 'checked' : ''}><span class="small">Time the lyrics automatically (free speech model that runs on this PC; one-time download of about 250 MB)</span></label>
      <div id="autoNow" style="margin:8px 0"></div>
      ${o.newSongs.length ? o.newSongs.slice(-10).reverse().map((n) => newSongRow(n)).join('') : '<p class="small muted">No new songs since the last check.</p>'}</div>
   </div>
  </div>`;
  $('main').scrollTop = quiet ? mainScroll : 0;
  $('#apSwitch').onclick = async () => { if (!s.enabled && !acct.youtube.connected && !acct.tiktok.connected && !confirm2()) return; await window.mp.ap.settings({ enabled: !s.enabled }); if (!s.enabled) { const added = await window.mp.ap.plan(); toast(added.length ? `AUTOPILOT on: planned ${added.length} release${added.length > 1 ? 's' : ''}` : 'AUTOPILOT on'); } else toast('AUTOPILOT off'); VIEWS.autopilot(); };
  function confirm2() { toast('Tip: connect YouTube or TikTok in Accounts so AUTOPILOT can upload'); return true; }
  $$('[data-ch]').forEach((c) => c.onchange = async () => { await window.mp.ap.settings({ channels: { ...s.channels, [c.dataset.ch]: c.checked } }); });
  $('#saveRules').onclick = async () => { await window.mp.ap.settings({ minScore: +$('#minScore').value, requireTier: $('#reqTier').checked, requireLyricsChecked: $('#reqLyr').checked, proStart: $('#proStart').value, cadenceWeeks: +$('#cadence').value, postHour: +$('#postHour').value, tiktokMode: $('#ttMode').value, ytAudited: $('#ytAud').checked, postAsap: $('#postAsap').checked }); toast('Rules saved'); VIEWS.autopilot(); };
  $('#apPlan').onclick = async () => { const a = await window.mp.ap.plan(); toast(a.length ? 'Planned: ' + a.join(', ') : 'No new songs passed the release checks'); VIEWS.autopilot(); };
  $('#apRun').onclick = async () => { if (!s.enabled) return toast('Switch AUTOPILOT on first'); toast('Running due items…'); await window.mp.ap.tick(); VIEWS.autopilot(); };
  $('#apScan').onclick = async () => { toast('Checking your folders…'); await window.mp.auto.scan(); toast('Folder check finished'); VIEWS.autopilot(); };
  $('#autoVid').onchange = async (e) => { await window.mp.ap.settings({ autoVideos: e.target.checked }); toast(e.target.checked ? 'New songs will get videos automatically' : 'Automatic videos off'); };
  if ($('#autoFix')) $('#autoFix').onchange = async (e) => { await window.mp.ap.settings({ autoFix: e.target.checked }); toast(e.target.checked ? 'New songs will be fixed automatically' : 'Automatic fixing off'); };
  $('#autoLyr').onchange = async (e) => { await window.mp.ap.settings({ autoLyrics: e.target.checked }); toast('Saved'); };
  $$('[data-make]').forEach((b) => b.onclick = async () => { await window.mp.auto.retry(b.dataset.make); toast('Making videos for this song…'); VIEWS.autopilot(); });
  $$('[data-open-song]').forEach((b) => b.onclick = async () => { await reloadLibrary(); S.song = b.dataset.openSong; go('studio'); });
  const hand = (attr, fn) => $$(`[data-${attr}]`).forEach((b) => b.onclick = () => { const i = pl.find((q) => q.id === b.getAttribute('data-' + attr)); if (i?.manual) fn(i.manual); });
  hand('yt-hand', (m) => { window.mp.show(m.file); window.mp.url('https://www.youtube.com/upload'); toast('Drag the highlighted file onto the YouTube page'); });
  hand('yt-title', (m) => { window.mp.copy(m.title); toast('Title copied'); });
  hand('yt-desc', (m) => { window.mp.copy(m.description); toast('Description copied'); });
  $$('[data-post]').forEach((b) => b.onclick = async () => {
    const x = ready.find((q) => q.id === b.dataset.post); if (!s.enabled) return toast('Switch AUTOPILOT on first');
    const yt = x.toPost.filter((k) => k.startsWith('yt_')).length, tt = x.toPost.length - yt;
    const what = [yt ? (s.ytAudited ? `• ${yt} uploaded to YouTube (${acct.youtube.channel || 'your channel'}) as PUBLIC` : `• ${yt} made ready for you to upload on youtube.com`) : '', tt ? `• ${tt} sent to TikTok (${acct.tiktok.nickname || 'your account'})${s.tiktokMode === 'direct' ? '' : ' as drafts for you to post'}` : ''].filter(Boolean).join('\n');
    if (!confirm(`Post "${x.title}" now?\n\n${what}\n\nPress OK only if you have watched the videos, the lyrics are right, and you have the rights to post this song.${x.eligibility.rights.ok ? '' : `\n\nRights check: ${x.eligibility.rights.why}`}`)) return;
    b.disabled = true; const out = await window.mp.ap.post(x.id);
    toast(out.ok ? `${x.title}: on its way` : out.error); VIEWS.autopilot(true);
  });
  autoNowLoop();
  $$('[data-url]').forEach((b) => b.onclick = () => window.mp.url(b.dataset.url));
  $$('[data-done]').forEach((b) => b.onclick = async () => { await window.mp.ap.item(b.dataset.done, { status: 'done', note: 'Marked done by you' }); VIEWS.autopilot(); });
  $$('[data-retry]').forEach((b) => b.onclick = async () => { await window.mp.ap.item(b.dataset.retry, { status: 'retry', attempts: 0, nextTry: 0 }); await window.mp.ap.tick(); VIEWS.autopilot(); });
  $$('[data-skip]').forEach((b) => b.onclick = async () => { await window.mp.ap.item(b.dataset.skip, { status: 'skipped' }); VIEWS.autopilot(); });
  $$('[data-rn]').forEach((b) => b.onclick = () => { S.song = b.dataset.rn; S.releaseTab = 'routenote'; go('release'); });
  $$('[data-go-song]').forEach((b) => b.onclick = () => { S.song = b.dataset.goSong; go('release'); });
};

/* ================= ACCOUNTS & SETTINGS ================= */
VIEWS.accounts = async () => {
  const a = await window.mp.acct.status(); const st = await window.mp.app.settings();
  const step = (n, t) => `<li style="margin:7px 0">${t}</li>`;
  $('#view').innerHTML = `<h1>Accounts & Settings</h1><p class="sub">Connect each account on its own official sign-in page. MusicPilot never sees your passwords. Access tokens are encrypted with Windows' own protection (DPAPI) and never written to logs.</p>
  ${a.encryption ? '' : '<div class="note" style="margin-bottom:14px">Windows encryption isn\'t available, so MusicPilot will refuse to save tokens.</div>'}
  <div class="grid g2" style="align-items:start">
   <div class="card"><div class="row between"><h2>YouTube</h2>${a.youtube.connected ? `<span class="pill t-ready">Connected · ${esc(a.youtube.channel)}</span>` : '<span class="pill t-work">Not connected</span>'}</div>
    <details ${a.youtube.connected ? '' : 'open'}><summary class="small b" style="cursor:pointer;margin-bottom:8px">One-time setup (about 10 minutes, free)</summary><ol class="small" style="padding-left:18px;margin:6px 0 12px">
      ${step(1, 'Open <a href="#" data-url="https://console.cloud.google.com/projectcreate" style="color:var(--accent)">Google Cloud Console</a> and create a project called "MusicPilot". No billing is needed.')}
      ${step(2, 'Open <a href="#" data-url="https://console.cloud.google.com/apis/library/youtube.googleapis.com" style="color:var(--accent)">YouTube Data API v3</a> and press <b>Enable</b>.')}
      ${step(3, 'Under <a href="#" data-url="https://console.cloud.google.com/auth/branding" style="color:var(--accent)">Google Auth Platform › Branding</a>, set up the consent screen (External). Then add your own Gmail under <b>Audience › Test users</b>.')}
      ${step(4, 'Under <a href="#" data-url="https://console.cloud.google.com/auth/clients" style="color:var(--accent)">Clients</a>, create an OAuth client of type <b>Desktop app</b>. Copy its Client ID and Client secret here.')}
      ${step(5, 'Press Connect, then sign in on Google\'s page and allow access.')}</ol>
      <div class="note small" style="margin-bottom:10px">YouTube keeps uploads from new API projects <b>private</b> until the project passes YouTube's free compliance audit. Locked videos can't be published later, so until then AUTOPILOT gives you each file and its text to upload on youtube.com. To lift the lock, apply with the <a href="#" data-url="https://support.google.com/youtube/contact/yt_api_form" style="color:inherit;text-decoration:underline">audit form</a>.</div></details>
    <div class="grid" style="gap:8px"><input id="ytId" placeholder="Client ID (…apps.googleusercontent.com)"><input id="ytSecret" type="password" placeholder="Client secret">
    <div class="row wrap"><button class="btn pri" id="ytConn">${a.youtube.connected ? 'Reconnect' : 'Connect YouTube'}</button>${a.youtube.connected ? '<button class="btn" id="ytDisc">Disconnect</button><button class="btn" id="ytSend">Upload a private test Short</button>' : ''}<span class="small muted" id="ytStat" style="flex-basis:100%"></span></div></div></div>
   <div class="card"><div class="row between"><h2>TikTok</h2>${a.tiktok.connected ? `<span class="pill t-ready">Connected · ${esc(a.tiktok.nickname || 'account')}</span>` : '<span class="pill t-work">Not connected</span>'}</div>
    <details ${a.tiktok.connected ? '' : 'open'}><summary class="small b" style="cursor:pointer;margin-bottom:8px">One-time setup (free; TikTok reviews the app)</summary><ol class="small" style="padding-left:18px;margin:6px 0 12px">
      ${step(1, 'Sign in at <a href="#" data-url="https://developers.tiktok.com/apps" style="color:var(--accent)">TikTok for Developers</a> and create an app ("MusicPilot", Individual). TikTok asks for a website, terms and privacy-policy links: a simple free page works.')}
      ${step(2, 'Add the products <b>Login Kit</b> and <b>Content Posting API</b>. In Login Kit, choose Desktop and add this redirect URI exactly: <code>http://127.0.0.1:*/callback/</code>')}
      ${step(3, 'Keep the scopes to <b>user.info.basic</b> and <b>video.upload</b>, and leave <b>Direct Post</b> off. Clips go to your TikTok inbox as drafts.')}
      ${step(4, 'Create a <b>Sandbox</b> and add your own TikTok account under <b>Target users</b>. Use the Sandbox client key and secret here to start straight away; submit the production app for review later.')}
      ${step(5, 'Paste the Client key and Client secret here and press Connect.')}</ol>
      <div class="note small" style="margin-bottom:10px">MusicPilot sends clips to your <b>TikTok inbox as drafts</b>: you open TikTok, check the caption and tap Post. TikTok's rules for fully automatic posting require choosing privacy by hand on every post, so drafts are the hands-off option.</div></details>
    <div class="grid" style="gap:8px"><input id="ttKey" placeholder="Client key"><input id="ttSecret" type="password" placeholder="Client secret">
    <div class="row wrap"><button class="btn pri" id="ttConn">${a.tiktok.connected ? 'Reconnect' : 'Connect TikTok'}</button>${a.tiktok.connected ? '<button class="btn" id="ttDisc">Disconnect</button><button class="btn" id="ttTest">Test</button><button class="btn" id="ttSend">Send a test clip to my drafts</button>' : ''}<span class="small muted" id="ttStat" style="flex-basis:100%"></span></div></div></div>
   <div class="card"><div class="row between"><h2>Spotify · RouteNote</h2><span class="pill t-work">Guided</span></div>
    <p class="small">RouteNote has no public upload API, so MusicPilot can't submit releases for you, and won't pretend to. It prepares everything, then walks you through RouteNote's own upload pages step by step, with copy buttons and the right files ready. Spotify only accepts music through distributors like this.</p>
    <div class="row"><button class="btn" data-url="https://routenote.com">Open RouteNote</button><button class="btn" data-go="release">Release section</button></div></div>
   <div class="card"><h2>App</h2>
    <label class="check" style="padding:6px 0"><input type="checkbox" id="sww" ${st.startWithWindows !== false ? 'checked' : ''}><span class="small">Start MusicPilot with Windows (in the tray), so AUTOPILOT keeps running</span></label>
    <label class="check" style="padding:6px 0"><input type="checkbox" id="ctt" ${st.closeToTray !== false ? 'checked' : ''}><span class="small">Closing the window keeps MusicPilot running in the tray</span></label>
    <label class="check" style="padding:6px 0"><input type="checkbox" id="ssm" ${st.showSongMaker ? 'checked' : ''}><span class="small">Show local song maker (experimental)<br><span class="muted">"Make a song" on your own graphics card with ACE-Step. Hidden for now; worth trying again after a PC upgrade.</span></span></label>
    <div class="row" style="margin-top:10px"><span class="small grow">Version <b>${esc(st.version)}</b></span><button class="btn sm" id="upd">Check for updates</button></div><div class="small muted" id="updStat" style="margin-top:6px"></div>
    <label class="small b" style="display:block;margin-top:10px">Update channel (GitHub repository)<input id="repo" value="${esc(st.updateRepo ?? 'jonathan-longden/musicpilot')}" style="width:100%;margin-top:4px"></label></div>
  </div>`;
  $$('[data-url]').forEach((b) => b.onclick = (e) => { e.preventDefault(); window.mp.url(b.dataset.url); });
  const conn = async (btn, statEl, fn) => { btn.disabled = true; $(statEl).textContent = 'Opening the official sign-in page in your browser…'; const r = await fn(); btn.disabled = false; $(statEl).textContent = r.ok ? 'Connected ✓' : r.error; if (r.ok) setTimeout(() => VIEWS.accounts(), 800); };
  $('#ytConn').onclick = (e) => conn(e.target, '#ytStat', () => window.mp.acct.ytConnect($('#ytId').value, $('#ytSecret').value));
  $('#ttConn').onclick = (e) => conn(e.target, '#ttStat', () => window.mp.acct.ttConnect($('#ttKey').value, $('#ttSecret').value));
  if ($('#ytDisc')) $('#ytDisc').onclick = async () => { await window.mp.acct.disconnect('youtube'); VIEWS.accounts(); };
  if ($('#ttDisc')) $('#ttDisc').onclick = async () => { await window.mp.acct.disconnect('tiktok'); VIEWS.accounts(); };
  const send = async (btn, statEl, which) => { btn.disabled = true; $(statEl).textContent = 'Uploading the test clip…'; const r = await window.mp.acct.test(which); btn.disabled = false;
    if (!r.ok) { $(statEl).textContent = r.error; return; }
    const x = r.result; $(statEl).innerHTML = which === 'youtube' ? `Uploaded "${esc(x.song)}" as a private Short. <a href="#" id="tsLink" style="color:var(--accent)">Open in YouTube Studio</a>` : x.status === 'FAILED' ? `TikTok rejected it: ${esc(x.fail)}` : `Sent "${esc(x.song)}" to your TikTok inbox (${esc(x.status)}). Open TikTok to see the draft.`;
    if ($('#tsLink')) $('#tsLink').onclick = (e) => { e.preventDefault(); window.mp.url(x.studio); }; };
  if ($('#ttSend')) $('#ttSend').onclick = (e) => send(e.target, '#ttStat', 'tiktok');
  if ($('#ytSend')) $('#ytSend').onclick = (e) => send(e.target, '#ytStat', 'youtube');
  if ($('#ttTest')) $('#ttTest').onclick = async () => { const r = await window.mp.acct.ttCreator(); $('#ttStat').textContent = r.ok ? `OK · connected as ${r.info.display_name || 'your account'}` : r.error; };
  $('#sww').onchange = async (e) => { await window.mp.app.settings({ startWithWindows: e.target.checked }); await window.mp.ap.settings({ startWithWindows: e.target.checked }); };
  $('#ctt').onchange = (e) => window.mp.app.settings({ closeToTray: e.target.checked });
  $('#ssm').onchange = async (e) => { const s = await window.mp.app.settings({ showSongMaker: e.target.checked }); applyMenuSettings(s); toast(e.target.checked ? '"Make a song" is back in the menu' : '"Make a song" hidden from the menu'); };
  $('#repo').onchange = (e) => window.mp.app.settings({ updateRepo: e.target.value.trim() });
  $('#upd').onclick = async () => { $('#updStat').textContent = 'Checking…'; const u = await window.mp.app.update(); $('#updStat').innerHTML = u.state === 'available' ? `Version ${esc(u.latest)} is available. <a href="#" id="getUpd" style="color:var(--accent)">Download the installer</a>` : esc(u.message || ''); if ($('#getUpd')) $('#getUpd').onclick = (e) => { e.preventDefault(); window.mp.app.openUpdate(u.url); }; };
};

/* ================= RouteNote guided submission (inside Spotify Release) ================= */
const RN_STATUS = ['Not started', 'Draft in RouteNote', 'Submitted', 'In review', 'Approved', 'Live on Spotify', 'Needs changes'];
function routenoteSteps(r, md, master) {
  const f = (k) => esc(md[k] ?? '');
  const copy = (label, val) => `<div class="row" style="margin:6px 0"><span class="small muted" style="width:150px;flex:none">${label}</span><code class="grow" style="background:#0f1219;border:1px solid var(--line);border-radius:8px;padding:6px 10px;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(val)}</code><button class="btn sm" data-cp="${esc(val)}">Copy</button></div>`;
  const u = r.userState.fields || {};
  return [
    ['Open RouteNote', `<p class="small">Sign in to your free account, hover <b>Distribution</b>, then choose <b>Create New Release</b>.</p><button class="btn sm" data-url="https://routenote.com">Open RouteNote</button>`],
    ['Release data', `<p class="small">Leave UPC blank (RouteNote gives you one free). For a single, the release title must match the track title exactly.</p>${copy('Release title', md.title)}`],
    ['Album details', `${copy('Primary artist', u.primary_artist || md.primary_artist)}${copy('Genre', md.genre_primary)}${copy('Release date', u.suggested_release_date || md.suggested_release_date)}${copy('℗ line', u.copyright_owner ? `℗ ${(u.suggested_release_date || '2027').slice(0, 4)} ${u.copyright_owner}` : 'Add the copyright owner on the Release tab first')}${copy('© line', u.copyright_owner ? `© ${(u.suggested_release_date || '2027').slice(0, 4)} ${u.copyright_owner}` : 'Add the copyright owner on the Release tab first')}`],
    ['Add audio', `<p class="small">Upload this file. RouteNote takes <b>FLAC</b> or 320 kbps MP3 at 44.1 kHz (not WAV), and this master is FLAC, 44.1 kHz, 16-bit, −14 LUFS.</p>${master ? `<button class="btn sm pri" data-show="${esc(master.path)}">Show the FLAC master</button>` : '<span class="small muted">No master found</span>'}`],
    ['Track details', `${copy('Track title', md.title)}${copy('Songwriter', u.songwriters || 'Enter your legal name on the Release tab')}${copy('Composer', u.composers || u.songwriters || 'Enter on the Release tab')}${copy('Explicit', /^y/i.test(u.explicit || '') ? 'Yes' : 'No')}${copy('Language', md.language)}${copy('Preview start (s)', String(Math.round(md.preview_start_seconds || 0)))}<p class="small muted">Tick the AI-generated declaration and give the Suno link: ${esc(md.ai_disclosure?.song_link || '')}</p>${copy('Suno link', md.ai_disclosure?.song_link || '')}`],
    ['Artwork', `<p class="small">Upload the 3000×3000 cover. The text on it matches the title and artist, as RouteNote's style guide requires.</p><button class="btn sm" data-show-cover="1">Show the cover file</button>`],
    ['Stores', `<p class="small">Choose <b>Spotify</b>, plus any others you want (Apple Music, Amazon, YouTube Music, TikTok/SoundOn…). Choose <b>Free</b> distribution (you keep 85%).</p>`],
    ['Submit and track', `<p class="small">Submit the release, then set the status below. RouteNote emails you when it's approved or needs changes. After it goes live, claim your profile in Spotify for Artists and pitch the next single.</p>`],
  ];
}

const _releaseDetails = VIEWS.release;
VIEWS.release = async () => {
  const tab = S.releaseTab || 'details';
  if (tab === 'details') await _releaseDetails(); else if (tab === 'routenote') await rnView(); else await calView();
  const head = $('#view').querySelector('.sub'); if (!head) return;
  const bar = document.createElement('div'); bar.className = 'tabs';
  bar.innerHTML = [['details', 'Release details'], ['routenote', 'Submit to RouteNote'], ['calendar', 'Release calendar']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-rt="${k}">${l}</button>`).join('');
  head.after(bar); bar.querySelectorAll('[data-rt]').forEach((b) => b.onclick = () => { S.releaseTab = b.dataset.rt; VIEWS.release(); });
  if (tab === 'details') rightsCard();
};

function rightsCard() {
  const r = song(S.song); if (!r) return;
  const us = r.userState = Object.assign({ checks: {}, fields: {} }, r.userState);
  const created = r.meta.suno_created;
  const col = $('#view').querySelector('.grid[style*="340px"] > .grid:last-child'); if (!col) return;
  const c = document.createElement('div'); c.className = 'card';
  c.innerHTML = `<h2>Rights & approval</h2><div class="kv small"><div>Made in Suno</div><div>${created ? esc(day(created)) : 'No Suno date in the file'}</div><div>Suno song ID</div><div>${esc(r.meta.suno_id || 'unknown')}</div></div>
   <p class="small muted">Commercial rights come from the plan you were on when the song was <b>made</b>; upgrading later doesn't apply them retroactively. AUTOPILOT compares this date with your Pro start date.</p>
   <label class="check"><input type="checkbox" id="rc" ${us.rightsConfirmed ? 'checked' : ''}><span class="small">I confirm I hold commercial rights to this song (e.g. made on Pro, or Suno granted them)</span></label>
   <label class="check"><input type="checkbox" id="ar" ${us.approvedForRelease ? 'checked' : ''}><span class="small">Approve for release even though its verdict is "${esc(r.tier)}"</span></label>`;
  col.prepend(c);
  c.querySelector('#rc').onchange = async (e) => { us.rightsConfirmed = e.target.checked; await saveUser(r); toast('Saved'); };
  c.querySelector('#ar').onchange = async (e) => { us.approvedForRelease = e.target.checked; await saveUser(r); toast('Saved'); };
}

async function rnView() {
  const R = S.lib.report.filter((r) => filesOf(r, (p) => /release\/metadata\.json$/.test(p)).length);
  const r = R.find((x) => x.id === S.song) || R[0]; S.song = r.id;
  const us = r.userState = Object.assign({ checks: {}, fields: {} }, r.userState); us.routenote = us.routenote || { status: 'Not started', step: 0, log: [] };
  const mdFile = filesOf(r, (p) => /release\/metadata\.json$/.test(p))[0]; const md = JSON.parse(await window.mp.readText(mdFile.path));
  const master = filesOf(r, (p) => /release\/.*master\.flac$/i.test(p))[0]; const cover = filesOf(r, (p) => /artwork\/cover_3000/.test(p))[0];
  const steps = routenoteSteps(r, md, master); const rn = us.routenote;
  $('#view').innerHTML = `<div class="row between" style="margin-bottom:6px"><h1>Spotify Release</h1>${songPicker(R, null, 'Release')}</div>
  <p class="sub">Guided RouteNote submission. You click through RouteNote's own pages; MusicPilot gives you every value and file. Nothing is uploaded without you.</p>
  <div class="grid" style="grid-template-columns:1fr 320px;align-items:start">
   <div class="card">${steps.map(([t, body], i) => `<details ${i === (rn.step || 0) ? 'open' : ''} style="border-bottom:1px solid var(--line);padding:10px 0"><summary class="row" style="cursor:pointer;list-style:none"><span class="score ${i < (rn.step || 0) ? 's-a' : 's-b'}" style="width:30px;height:30px;font-size:13px;border-radius:9px">${i < (rn.step || 0) ? '✓' : i + 1}</span><b class="grow">${t}</b>${i === (rn.step || 0) ? `<button class="btn sm" data-next="${i}">Done, next</button>` : ''}</summary><div style="padding:8px 0 4px 42px">${body}</div></details>`).join('')}</div>
   <div class="grid" style="gap:16px">
    <div class="card"><h2>Status</h2><select id="rnStatus" style="width:100%">${RN_STATUS.map((s) => `<option ${rn.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
     <label class="small b" style="display:block;margin-top:10px">UPC (from RouteNote, optional)<input id="rnUpc" value="${esc(rn.upc || '')}" style="width:100%;margin-top:4px"></label>
     <div class="small muted" style="margin-top:10px">${(rn.log || []).slice(-6).reverse().map((l) => `${esc(day(l.at))}: ${esc(l.status)}`).join('<br>') || 'No status changes yet.'}</div></div>
    <div class="card"><img src="${coverOf(r)}" style="width:100%;border-radius:10px"><div class="small muted" style="margin-top:6px">${esc(md.title)} · ${esc((us.fields.primary_artist || md.primary_artist))}</div></div>
   </div></div>`;
  bindPicker(() => rnView().then(() => VIEWS.release()));
  $$('[data-cp]').forEach((b) => b.onclick = () => { window.mp.copy(b.dataset.cp); toast('Copied'); });
  $$('[data-url]').forEach((b) => b.onclick = () => window.mp.url(b.dataset.url));
  $$('[data-show]').forEach((b) => b.onclick = () => window.mp.show(b.dataset.show));
  $$('[data-show-cover]').forEach((b) => b.onclick = () => cover && window.mp.show(cover.path));
  $$('[data-next]').forEach((b) => b.onclick = async (e) => { e.preventDefault(); rn.step = +b.dataset.next + 1; await saveUser(r); VIEWS.release(); });
  $('#rnStatus').onchange = async (e) => { rn.status = e.target.value; rn.log = [...(rn.log || []), { at: new Date().toISOString(), status: rn.status }]; await saveUser(r); toast('Status saved'); VIEWS.release(); };
  $('#rnUpc').onchange = async (e) => { rn.upc = e.target.value.trim(); await saveUser(r); };
}

async function calView() {
  const o = await window.mp.ap.overview(); const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const ev = [...o.plan.map((i) => ({ d: i.due, t: `${KIND[i.kind] || i.kind}: ${i.title}`, k: i.kind, s: i.status }))];
  for (const r of S.lib.report) { const d = r.userState?.fields?.suggested_release_date; if (d && !o.plan.some((i) => i.songId === r.id && i.kind === 'release_day')) ev.push({ d: d + 'T00:00', t: `Planned release: ${r.title}`, k: 'release_day', s: 'draft' }); }
  const months = [0, 1, 2, 3, 4, 5].map((m) => new Date(start.getFullYear(), start.getMonth() + m, 1));
  const color = (k) => k === 'release_day' ? 'var(--good)' : k.startsWith('yt') ? '#f87171' : k.startsWith('tiktok') ? '#60a5fa' : 'var(--warn)';
  $('#view').innerHTML = `<h1>Spotify Release</h1><p class="sub">Release calendar: release days, RouteNote deadlines, YouTube and TikTok posts.</p>
  <div class="row small" style="gap:16px;margin-bottom:12px"><span><span class="statusdot" style="background:var(--good)"></span> Release day</span><span><span class="statusdot" style="background:#f87171"></span> YouTube</span><span><span class="statusdot" style="background:#60a5fa"></span> TikTok</span><span><span class="statusdot" style="background:var(--warn)"></span> RouteNote</span></div>
  <div class="grid g3">${months.map((m) => { const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(); const lead = (m.getDay() + 6) % 7;
    return `<div class="card tight"><h3 style="color:var(--text)">${m.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h3><div style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px;font-size:11px">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<div class="dim" style="text-align:center">${x}</div>`).join('')}${'<div></div>'.repeat(lead)}${Array.from({ length: days }, (_, i) => { const dd = new Date(m.getFullYear(), m.getMonth(), i + 1); const es = ev.filter((e) => new Date(e.d).toDateString() === dd.toDateString()); const today = dd.toDateString() === now.toDateString();
      return `<div title="${esc(es.map((e) => e.t).join('\n'))}" style="min-height:34px;border-radius:6px;padding:3px;background:${es.length ? '#1a1e29' : 'transparent'};${today ? 'outline:1px solid var(--accent)' : ''}"><div class="${today ? 'b' : 'muted'}">${i + 1}</div><div>${es.slice(0, 4).map((e) => `<span class="statusdot" style="width:6px;height:6px;background:${color(e.k)}"></span>`).join(' ')}</div></div>`; }).join('')}</div></div>`; }).join('')}</div>
  <div class="card" style="margin-top:16px"><h2>Coming up</h2><table>${ev.filter((e) => new Date(e.d) >= new Date(now.toDateString())).sort((a, b) => a.d.localeCompare(b.d)).slice(0, 30).map((e) => `<tr><td class="small" style="width:170px">${esc(when(e.d))}</td><td class="small"><span class="statusdot" style="background:${color(e.k)}"></span> ${esc(e.t)}</td><td class="small muted">${esc((STATUS[e.s] || [e.s])[0] || '')}</td></tr>`).join('') || '<tr><td class="muted">Nothing scheduled. Switch on AUTOPILOT, or set release dates on the Release details tab.</td></tr>'}</table></div>`;
}


// ---------- live dashboard: works out what still needs doing from the real state ----------
window.liveDashboard = async (fr) => {
  const box = $('#liveActions'), pipe = $('#livePipe'); if (!box) return;
  const [ov, acct] = await Promise.all([window.mp.ap.overview(), window.mp.acct.status()]);
  const dashPath = dataPath('user', '_dashboard.json');
  let dash = {}; try { dash = JSON.parse(await window.mp.readText(dashPath) || '{}'); } catch { dash = {}; }
  dash.dismissed = dash.dismissed || [];
  const R = S.lib.report, s = ov.settings, acts = [];
  const add = (level, text, go, songId, key) => acts.push({ level, text, go, songId, key: key || text });
  if (!acct.youtube.connected) add('block', 'Connect YouTube so AUTOPILOT can upload your videos.', 'accounts');
  if (!acct.tiktok.connected) add('block', 'Connect TikTok so AUTOPILOT can send clips to your drafts.', 'accounts');
  if (!s.enabled) add('warn', 'AUTOPILOT is switched off. Turn it on when you are ready.', 'autopilot');
  const planned = new Set((ov.plan || []).map((i) => i.songId));
  const top = ov.songs.filter((x) => x.tier === 'Release-ready' || (R.find((r) => r.id === x.id)?.userState?.approvedForRelease));
  const needRights = top.filter((x) => !x.eligibility.ok && x.eligibility.rights && !x.eligibility.rights.ok);
  if (needRights.length && !s.proStart) add('block', `Enter the date your Suno Pro plan started (AUTOPILOT → Rules). Until then MusicPilot can't tell whether ${needRights.map((x) => x.title).join(', ')} may be released. Songs made before Pro can't be distributed.`, 'autopilot', null, 'prostart');
  for (const x of top) {
    if (x.eligibility.ok) continue;
    const why = x.eligibility.why.filter((w) => !(needRights.length && !s.proStart && /Pro plan|Suno/.test(w)));
    if (why.length) add('block', `${x.title}: ${why.join('; ')}.`, 'release', x.id, 'elig:' + x.id);
  }
  for (const id of planned) {
    const r = R.find((q) => q.id === id); const st = r?.userState?.routenote?.status || 'Not started';
    if (r && (st === 'Not started' || st === 'Draft in RouteNote' || st === 'Needs changes'))
      add(st === 'Needs changes' ? 'block' : 'warn', st === 'Draft in RouteNote' ? `${r.title}: your RouteNote draft is ready. Tick RouteNote's terms, choose Free distribution and press Complete Release, then set the status to Submitted here.` : st === 'Needs changes' ? `${r.title}: RouteNote asked for changes.` : `${r.title}: submit it to RouteNote (it is in the release plan).`, 'release', id, 'rn:' + id + ':' + st);
  }
  // creative notes from the quality review: kept until you tick them off (generic ones are now checked live above)
  for (const a of (fr.actions || [])) {
    if (/^(Confirm you were on a paid Suno|Add your legal name|Artist name:)/.test(a.text)) continue;
    if (/^Midnight Shooting Stars/.test(a.text) && R.find((r) => r.id === 'midnight-shooting-stars')?.userState?.lyricsChecked) continue;
    add('warn', a.text, /lyrics|Lyric Editor|line/i.test(a.text) ? 'lyrics' : null, null, 'note:' + a.text.slice(0, 40));
  }
  const shown = acts.filter((a) => !dash.dismissed.includes(a.key));
  box.innerHTML = shown.length ? shown.map((a, i) => `<div class="check" style="align-items:flex-start"><span class="statusdot" style="background:${a.level === 'block' ? 'var(--bad)' : 'var(--warn)'};margin-top:7px"></span><span class="small grow">${esc(a.text)}</span>
    ${a.go ? `<button class="btn sm" data-act-go="${i}">Fix</button>` : ''}${(a.key.startsWith('note:') || /before your Pro plan/.test(a.text)) ? `<button class="btn sm" data-act-done="${i}">Done</button>` : ''}</div>`).join('') : '<p class="small" style="color:var(--good)">✓ Nothing outstanding. AUTOPILOT has everything it needs.</p>';
  $$('[data-act-go]').forEach((b) => b.onclick = () => { const a = shown[+b.dataset.actGo]; go(a.go, a.songId || undefined); });
  $$('[data-act-done]').forEach((b) => b.onclick = async () => { dash.dismissed.push(shown[+b.dataset.actDone].key); await window.mp.writeJSON(dashPath, dash); window.liveDashboard(fr); });
  // live pipeline
  const P = (fr.pipeline || []).filter((p) => !/^(Upload to YouTube|Distribute to Spotify|Release metadata)/.test(p.stage)).map((p) => ({ ...p }));
  const metaOk = top.filter((x) => R.find((r) => r.id === x.id)?.userState?.fields?.songwriters).length;
  P.push({ stage: 'Release metadata & credits', status: metaOk === top.length && top.length ? 'done' : metaOk ? 'partial' : 'blocked', detail: `${metaOk} of ${top.length} release-ready songs have credits` });
  const conn = [acct.youtube.connected && 'YouTube', acct.tiktok.connected && 'TikTok'].filter(Boolean);
  P.push({ stage: 'YouTube / TikTok', status: conn.length === 2 ? 'done' : conn.length ? 'partial' : 'blocked', detail: conn.length ? conn.join(' + ') + ' connected' + (s.enabled ? ', AUTOPILOT on' : ', AUTOPILOT off') : 'Not connected' });
  const rn = R.map((r) => r.userState?.routenote?.status).filter((x) => x && x !== 'Not started');
  const live = rn.filter((x) => x === 'Live on Spotify').length;
  P.push({ stage: 'Distribute to Spotify (RouteNote)', status: live ? 'done' : rn.length ? 'partial' : 'blocked', detail: rn.length ? `${rn.length} in progress${live ? `, ${live} live` : ''}: ${[...new Set(rn)].join(', ')}` : 'Nothing submitted yet' });
  pipe.innerHTML = P.map((p) => `<div class="row" style="margin:7px 0"><span class="statusdot" style="background:${p.status === 'done' ? 'var(--good)' : p.status === 'partial' ? 'var(--warn)' : 'var(--bad)'}"></span><span class="grow small">${esc(p.stage)}</span><span class="small muted">${esc(p.detail)}</span></div>`).join('') + '<button class="btn sm" style="margin-top:8px" data-go="processing">Open processing dashboard</button>';
};

/* ---- new songs (auto-import) ---- */
const AUTO_LABEL = { needs_review: ['Waiting', 't-work'], queued: ['Queued', 't-work'], processing: ['Making…', 't-fix'], done: ['Ready ✓', 't-ready'], duplicate: ['Already in your library', 't-keep'], not_sure: ['Is this yours?', 't-fix'], error: ['Failed', 't-not'] };
function newSongRow(n) {
  const [lab, cls] = AUTO_LABEL[n.status] || [n.status || '', ''];
  const btn = n.status === 'done' && n.songId ? `<button class="btn sm" data-open-song="${esc(n.songId)}">Open videos</button>`
    : ['not_sure', 'error'].includes(n.status) ? `<button class="btn sm" data-make="${esc(n.path)}">Make videos</button>` : '';
  const detail = n.status === 'processing' ? `${esc(n.step || '')}` : esc(n.error || n.note || n.next || '');
  return `<div class="check" data-auto-row="${esc(n.path)}"><div class="small grow" style="min-width:0"><div class="row wrap" style="gap:6px"><b>${esc(n.title || n.path)}</b><span class="pill ${cls}">${lab}</span>${n.format ? `<span class="muted">${esc(n.format)}</span>` : ''}</div>
    <div class="muted" style="margin-top:2px">${detail}</div>${n.status === 'processing' ? `<div class="progress" style="margin-top:6px"><i style="width:${Math.round((n.progress || 0) * 100)}%"></i></div>` : ''}</div>${btn}</div>`;
}
let autoTimer = null;
function autoNowLoop() {
  clearInterval(autoTimer);
  const paint = async () => {
    const box = document.getElementById('autoNow'); if (!box) return clearInterval(autoTimer);
    const st = await window.mp.auto.status(); const c = st.current;
    box.innerHTML = c ? `<div class="note info"><b>Now making: ${esc(c.title || '')}</b><br>${esc(c.step)} · ${Math.round((c.p || 0) * 100)}%<div class="progress" style="margin-top:6px"><i style="width:${Math.round((c.p || 0) * 100)}%"></i></div>${st.queued.length ? `<div class="small muted" style="margin-top:4px">Next: ${st.queued.map(esc).join(', ')}</div>` : ''}<div class="small muted" style="margin-top:4px">You can close this window: MusicPilot keeps working in the tray.</div></div>` : '';
  };
  paint(); autoTimer = setInterval(paint, 2000);
}
async function reloadLibrary() { const lib = await window.mp.load(); if (lib) S.lib = lib; }
