// MusicPilot AI — "Suno": Suno's own website inside MusicPilot. You sign in on Suno's real sign-in page and use it exactly
// as on the web. Songs you download here are saved into your Suno inbox and added to your library automatically.
// MusicPilot never clicks, types or generates anything on Suno for you, and never sees your Suno password or cookies.
(function () {
  const SU = window.mp.suno;
  const st = (S.suno = S.suno || { page: null, last: null, recent: [], browser: { on: false } });
  const shortUrl = (u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname === '/' ? '' : x.pathname); } catch { return u || ''; } };

  SU.onEvent((_e, ev) => {
    if (ev.type === 'state') { st.page = ev; if (S.view === 'suno') paintBar(); return; }
    if (ev.type === 'downloading') st.last = { text: `Saving ${ev.name}…`, cls: '' };
    if (ev.type === 'saved') { st.last = { text: ev.message + (ev.kind === 'audio' ? ' · adding it to your library' : ''), cls: 'ok' }; toast(ev.message); }
    if (ev.type === 'imported') st.last = { text: ev.already ? `${ev.title} is already in your library` : `${ev.title} is being checked and fixed${ev.lyrics ? ' (with your lyrics)' : ''}. Progress on the AUTOPILOT page.`, cls: 'ok' };
    if (ev.type === 'failed') st.last = { text: ev.message, cls: 'bad' };
    if (S.view === 'suno') paintStatus();
  });

  function paintBar() {
    const p = st.page || {}; const el = $('#sunoAddr'); if (!el) return;
    const where = p.where || 'suno';
    el.innerHTML = where === 'suno'
      ? `<span class="lock">🔒</span><span>You are on <b>suno.com</b></span><span class="dim small sunourl">${esc(shortUrl(p.url))}</span>`
      : `<span class="lock">🔑</span><span>Signing in on <b>${esc(p.host || '')}</b></span><span class="dim small sunourl">${esc(shortUrl(p.url))}</span>`;
    $('#suBack').disabled = !p.canGoBack; $('#suFwd').disabled = !p.canGoForward;
    $('#suReload').textContent = p.loading ? '✕' : '⟳'; $('#suReload').title = p.loading ? 'Stop' : 'Reload';
    const g = $('#sunoGoogle'); if (g) g.style.display = /(^|\.)accounts\.google\.com$/.test(p.host || '') && /rejected|disallowed|unsupported/i.test(p.url || '') ? '' : 'none';
    const err = $('#sunoErr'); if (err) { err.textContent = p.error ? `${p.error}. Check your internet connection, then press Reload (⟳).` : ''; err.style.display = p.error ? '' : 'none'; }
  }
  function paintBrowser() {
    const el = $('#sunoBrowserOn'); if (!el) return; const b = st.browser || {};
    el.style.display = b.on ? '' : 'none';
    if (!b.on) return;
    el.innerHTML = `<b>Suno in your browser is on.</b> New songs you download from Suno go to your Downloads folder${st.downloads || b.downloads ? ' (' + esc(b.downloads || st.downloads) + ')' : ''}; MusicPilot copies each one into your Suno inbox and adds it to your library. Your downloads are left where they are. <button class="btn sm" id="suOpenB">Open Suno in my browser</button> <button class="btn sm" id="suOffB">Turn off</button>`;
    $('#suOpenB').onclick = () => window.mp.url('https://suno.com/create');
    $('#suOffB').onclick = async () => { st.browser = await SU.browserMode(false); paintBrowser(); toast('Stopped watching Downloads for Suno songs'); };
  }
  function paintStatus() { const el = $('#sunoStatus'); if (!el) return; el.className = 'sunostatus small ' + (st.last ? st.last.cls : ''); el.textContent = st.last ? st.last.text : 'Download a song (MP3 or WAV) on Suno and it lands in your Suno inbox, then your library.'; }

  let ro = null;
  function place() {
    const host = $('#sunoHost'); if (!host || S.view !== 'suno') return;
    const b = host.getBoundingClientRect();
    SU.show({ x: b.left, y: b.top, width: b.width, height: b.height }).then((s) => { if (s) { st.page = { ...(st.page || {}), ...s }; paintBar(); } });
  }

  VIEWS.suno = async () => {
    const info = await SU.info().catch(() => ({}));
    $('#view').innerHTML = `<div class="sunowrap">
      <div class="sunobar">
        <button class="btn sm" id="suBack" title="Back">←</button><button class="btn sm" id="suFwd" title="Forward">→</button>
        <button class="btn sm" id="suReload" title="Reload">⟳</button><button class="btn sm" id="suHome" title="Suno Create page">⌂ Create</button>
        <div class="sunoaddr grow" id="sunoAddr"></div>
        <button class="btn sm" id="suBrowser" title="Open Suno in your normal web browser; songs you download there still come into MusicPilot">🌐 Use Suno in my browser</button>
        <button class="btn sm" id="suInbox" title="${esc(info.inbox || '')}">📂 Suno inbox</button>
      </div>
      <div class="sunonote small">This is Suno's own website: sign in with your Suno account and use it as normal. Songs made on Suno's <b>free plan can't be released or monetised</b>; you need <b>Pro or Premier</b> for releases. Downloads go to your Suno inbox and into your library as <b>wilbous</b>.</div>
      <div class="sunoerr small" id="sunoErr" style="display:none"></div>
      <div class="sunogoogle small" id="sunoGoogle" style="display:none"><b>Google doesn't allow signing in inside apps</b> (MusicPilot included), so this page can't use "Sign in with Google".
        Either press ← and choose <b>phone number, Apple, Microsoft or Discord</b> (only if your Suno account already uses one, or you may get a new empty account),
        or <button class="btn sm pri" id="suBrowser2">🌐 Use Suno in my browser</button> where Google sign-in works. Songs you download there still come into MusicPilot.</div>
      <div class="sunobrowser small" id="sunoBrowserOn" style="display:none"></div>
      <div id="sunoHost" class="sunohost"><div class="muted small" style="padding:20px">Opening suno.com…</div></div>
      <div id="sunoStatus" class="sunostatus small"></div>
    </div>`;
    $('#suBack').onclick = () => SU.nav('back'); $('#suFwd').onclick = () => SU.nav('forward');
    $('#suReload').onclick = () => SU.nav(st.page && st.page.loading ? 'stop' : 'reload'); $('#suHome').onclick = () => SU.nav('home');
    $('#suInbox').onclick = () => SU.openInbox();
    const turnOn = async () => { st.browser = await SU.browserMode(true); paintBrowser(); toast('Suno opened in your browser. Downloads from it will come into MusicPilot'); };
    $('#suBrowser').onclick = turnOn; $('#suBrowser2').onclick = turnOn;
    st.browser = info.browser || { on: false }; st.downloads = info.downloads || ''; paintBrowser();
    paintBar(); paintStatus();
    if (ro) ro.disconnect(); ro = new ResizeObserver(() => place()); ro.observe($('#sunoHost'));
    requestAnimationFrame(place);
  };
  window.addEventListener('resize', () => { if (S.view === 'suno') place(); });
})();
