// The Suno page: Suno's own website (https://suno.com/create) shown inside MusicPilot, in its own saved browser session
// ("persist:suno"), so Jonathan signs in once on Suno's real sign-in page and stays signed in.
// MusicPilot does not inject scripts into Suno's pages, does not read or store his Suno cookies or tokens, and never
// clicks or generates anything for him. It only shows the page, lets Suno's sign-in pop-ups open, opens other links in
// his normal browser, and catches the files he downloads (see catcher.js).
const { WebContentsView, BrowserWindow, session, shell } = require('electron');
const { classifyUrl, hostOf, plainUserAgent } = require('./catcher');

const HOME = 'https://suno.com/create';
const PARTITION = 'persist:suno';
const SAFE_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen', 'media', 'pointerLock', 'window-management']);

function createSunoPage({ win, catcher, onState = () => { }, log = () => { }, partition = PARTITION, home = HOME }) {
  let view = null, added = false, visible = false, lastError = null;
  const ses = session.fromPartition(partition);
  ses.setUserAgent(plainUserAgent(ses.getUserAgent()));
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(SAFE_PERMISSIONS.has(perm)));
  if (catcher) catcher.attach(ses);
  const prefs = { partition, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true };

  const openOutside = (u) => { if (/^https?:\/\//i.test(u)) shell.openExternal(u).catch(() => { }); };
  const state = () => {
    if (!view) return { url: home, host: hostOf(home), where: 'suno', loading: false, canGoBack: false, canGoForward: false, title: 'Suno' };
    const wc = view.webContents, u = wc.getURL() || home, h = wc.navigationHistory;
    return { url: u, host: hostOf(u), where: classifyUrl(u), loading: wc.isLoading(), canGoBack: h ? h.canGoBack() : wc.canGoBack(), canGoForward: h ? h.canGoForward() : wc.canGoForward(), title: wc.getTitle(), error: lastError };
  };
  const send = () => { try { onState(state()); } catch { } };

  // sign-in pop-ups: proper windows in the same Suno session; their own links follow the same rules
  function guardPopup(child) {
    child.setMenuBarVisibility(false);
    child.webContents.on('will-navigate', (e, url) => { const c = classifyUrl(url); if (c === 'external' || c === 'blocked') { e.preventDefault(); if (c === 'external') openOutside(url); } });
    child.webContents.setWindowOpenHandler(({ url }) => { const c = classifyUrl(url); if (c === 'external') openOutside(url); return c === 'external' || c === 'blocked' ? { action: 'deny' } : { action: 'allow', overrideBrowserWindowOptions: popupOptions() }; });
  }
  const popupOptions = () => ({ width: 520, height: 720, parent: win, modal: false, autoHideMenuBar: true, title: 'Sign in to Suno', backgroundColor: '#ffffff', webPreferences: { ...prefs } });

  function ensure() {
    if (view) return view;
    view = new WebContentsView({ webPreferences: prefs });
    view.setBackgroundColor('#0b0d12');
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      const c = classifyUrl(url);
      if (c === 'auth' || c === 'blank') return { action: 'allow', overrideBrowserWindowOptions: popupOptions() };
      if (c === 'suno') { wc.loadURL(url); return { action: 'deny' }; }
      if (c === 'external') openOutside(url);
      return { action: 'deny' };
    });
    wc.on('did-create-window', (child) => guardPopup(child));
    const guardNav = (e, url) => { const c = classifyUrl(url); if (c === 'external') { e.preventDefault(); openOutside(url); } else if (c === 'blocked') e.preventDefault(); };
    wc.on('will-navigate', guardNav);
    wc.on('did-start-loading', () => { lastError = null; });
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated']) wc.on(ev, send);
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain && code !== -3) { lastError = "Suno didn't load (" + desc + ')'; log('suno', 'page did not load', `${desc} (${code}) ${url}`); send(); } });
    wc.on('render-process-gone', () => { lastError = 'The Suno page stopped'; log('suno', 'page crashed', ''); send(); });
    wc.loadURL(home);
    return view;
  }

  return {
    session: ses,
    show(b) {
      ensure();
      if (!added) { win.contentView.addChildView(view); added = true; }
      if (b) view.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) });
      view.setVisible(true); visible = true; send(); return state();
    },
    hide() { if (view) view.setVisible(false); visible = false; },   // the page keeps running, so downloads carry on
    nav(cmd) {
      ensure(); const wc = view.webContents, h = wc.navigationHistory;
      if (cmd === 'back') (h ? h.goBack() : wc.goBack());
      else if (cmd === 'forward') (h ? h.goForward() : wc.goForward());
      else if (cmd === 'reload') wc.reload();
      else if (cmd === 'stop') wc.stop();
      else if (cmd === 'home') wc.loadURL(home);
      return state();
    },
    state, isVisible: () => visible, webContents: () => view && view.webContents,
  };
}

module.exports = { createSunoPage, HOME, PARTITION };
