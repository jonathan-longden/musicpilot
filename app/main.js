// MusicPilot AI — Electron main process
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, Tray, Notification, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const AUDIO_EXT = ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.wma'];
let win, tray, quitting = false;
const vault = require('./services/vault');
const youtube = require('./services/youtube');
const tiktok = require('./services/tiktok');
const media = require('./services/media');
const autopilot = require('./services/autopilot');
const updater = require('./services/updater');
const pipeline = require('./services/pipeline');
const workerhost = require('./services/workerhost');
const doctor = require('./services/doctor');
const { createSongMaker } = require('./services/songmaker');
const { createCatcher } = require('./services/suno/catcher');
const { createInboxWatcher } = require('./services/suno/inbox');
let songmaker = null, songHook = null, sunoPage = null, sunoCatcher = null, sunoWatcher = null, sunoHook = null, sunoDownloads = null, sunoRoot = null;
const sunoFromBrowser = new Set();   // inbox copies of songs downloaded from Suno in his normal browser
const sunoRecent = [];   // last few things caught from Suno, for the Suno page
if (process.env.MP_USERDATA) app.setPath('userData', process.env.MP_USERDATA);   // tests only
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.setAppUserModelId('ai.musicpilot.app');

function findLibraryRoot() {
  const candidates = [
    path.resolve(path.dirname(process.execPath), '..'),            // .../MusicPilot/MusicPilot AI/MusicPilot AI.exe
    path.join(app.getPath('music'), 'MusicPilot'),
    path.resolve(__dirname, '..', '..', '..'),
  ];
  for (const k of ['documents', 'desktop', 'home']) { try { candidates.push(path.join(app.getPath(k), 'MusicPilot')); } catch { } }
  if (process.env.MP_LIBRARY) candidates.unshift(process.env.MP_LIBRARY);
  const saved = readSettings().libraryRoot;
  if (saved) candidates.unshift(saved);
  for (const c of candidates) if (fs.existsSync(path.join(c, 'data', 'report.json'))) {
    // remember it, so a new version installed somewhere else still finds the library
    if (saved !== c && !process.env.MP_LIBRARY) { try { writeSettings({ ...readSettings(), libraryRoot: c }); } catch { } }
    return c;
  }
  return null;
}

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function readSettings() { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 1)); }

function readJSON(p, fallback = null) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }

function listDir(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listDir(p, base));
    else out.push({ path: p, name: e.name, rel: path.relative(base, p), size: fs.statSync(p).size });
  }
  return out;
}

function loadLibrary(root) {
  const data = path.join(root, 'data');
  const report = readJSON(path.join(data, 'report.json'), []);
  const songsDir = path.join(root, 'Songs');
  const folders = fs.existsSync(songsDir) ? fs.readdirSync(songsDir) : [];
  for (const r of report) {
    r.meta = readJSON(path.join(data, 'meta', r.id + '.json'), {});
    r.lyricsDoc = readJSON(path.join(data, 'lyrics', r.id + '.json'), { lines: [] });
    r.analysis = readJSON(path.join(data, 'analysis', r.id + '.json'), {});
    r.userState = readJSON(path.join(data, 'user', r.id + '.json'), {});
    const folder = (r.folder_name && folders.includes(r.folder_name)) ? r.folder_name : (folders.find(f => f.replace(/^\d+\s*-\s*/, '') === r.title) || folders.find(f => f.endsWith(r.title)));
    r.folder = folder ? path.join(songsDir, folder) : null;
    r.files = r.folder ? listDir(r.folder) : [];
    r.audioExists = r.device_path ? fs.existsSync(r.device_path) : false;
  }
  return { root, report, finalReport: readJSON(path.join(data, 'final_report.json'), null), distributors: readJSON(path.join(data, 'distributors.json'), []) };
}

function scanForAudio(roots, known) {
  const found = [];
  const walk = (d, depth) => {
    if (depth > 6) return;
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'MusicPilot' || e.name === 'MusicPilot fixed') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (AUDIO_EXT.includes(path.extname(e.name).toLowerCase())) {
        let st; try { st = fs.statSync(p); } catch { continue; }
        if (st.size < 300 * 1024) continue;     // skip tiny sound effects
        found.push({ path: p, name: e.name, size: st.size, mtime: st.mtimeMs, known: known.includes(p.toLowerCase()) });
      }
    }
  };
  roots.forEach(r => walk(r, 0));
  return found;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700, backgroundColor: '#0b0d12', title: 'MusicPilot AI', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, webSecurity: false },
  });
  Menu.setApplicationMenu(null);
  win.on('close', (e) => { const st = readSettings(); if (!quitting && st.closeToTray !== false) { e.preventDefault(); win.hide(); if (!st.trayHint) { notify('MusicPilot is still running', 'AUTOPILOT keeps working in the system tray. Right-click the tray icon to quit.'); writeSettings({ ...st, trayHint: true }); } } });
  if (process.argv.includes('--hidden')) win.once('ready-to-show', () => win.hide());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  if (process.env.MP_SHOT) selfTest(process.env.MP_SHOT);
}

// developer self-test: visit every view and save screenshots (only when MP_SHOT is set)
async function selfTest(dir) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  win.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 2) fs.appendFileSync(path.join(dir, 'console.txt'), msg + '\n'); });
  await new Promise(r => win.webContents.once('did-finish-load', r)); await wait(2500);
  const steps = (process.env.MP_STEPS || 'dashboard,library,reports,lyrics,studio,social,release,processing').split(',');
  for (const v of steps) {
    const [view, extra] = v.split(':');
    await win.webContents.executeJavaScript(`go('${view}'); ${extra ? extra.replace(/~/g, ',') : ''}`).catch(e => fs.appendFileSync(path.join(dir, 'console.txt'), 'EXEC ' + e + '\n'));
    await wait(2500);
    const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(dir, view + (extra ? '_x' : '') + '.png'), img.toPNG());
  }
  app.quit();
}

ipcMain.handle('auto:status', () => pipeline.status());
ipcMain.handle('auto:retry', (_e, p) => pipeline.retry(p));
ipcMain.handle('auto:remake', (_e, id) => pipeline.remake(id));
ipcMain.handle('auto:scan', async () => { const root = findLibraryRoot(); if (!root) return null; await autopilot.scanNew([app.getPath('music'), app.getPath('downloads')]); pipeline.enqueuePending(); return pipeline.status(); });

// developer test: process the inbox once and quit (only when MP_AUTOTEST is set)
async function autoTest(root) {
  const out = process.env.MP_AUTOTEST; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now(); pipeline.enqueuePending(); await wait(500);
  while (pipeline.status().running) { fs.appendFileSync(out, JSON.stringify({ t: Math.round((Date.now() - t0) / 1000), ...pipeline.status().current }) + '\n'); await wait(5000); }
  fs.appendFileSync(out, 'FINISHED ' + Math.round((Date.now() - t0) / 1000) + 's\n'); quitting = true; app.quit();
}

ipcMain.handle('lib:load', () => { const root = findLibraryRoot(); return root ? loadLibrary(root) : null; });
ipcMain.handle('lib:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose your MusicPilot folder', properties: ['openDirectory'] });
  if (r.canceled) return null;
  const s = readSettings(); s.libraryRoot = r.filePaths[0]; writeSettings(s);
  return fs.existsSync(path.join(r.filePaths[0], 'data', 'report.json')) ? loadLibrary(r.filePaths[0]) : null;
});
ipcMain.handle('fs:writeJSON', (_e, p, obj) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj, null, 1)); return true; });
ipcMain.handle('fs:writeText', (_e, p, txt) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, txt); return true; });
ipcMain.handle('fs:writeBinary', (_e, p, buf) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(buf)); return p; });
ipcMain.handle('fs:readText', (_e, p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } });
ipcMain.handle('fs:exists', (_e, p) => fs.existsSync(p));
ipcMain.handle('fs:list', (_e, p) => listDir(p));
ipcMain.handle('shell:open', (_e, p) => shell.openPath(p));
ipcMain.handle('shell:show', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('shell:url', (_e, u) => { if (/^https:\/\//.test(u)) shell.openExternal(u); });
ipcMain.handle('clip:write', (_e, t) => { clipboard.writeText(t); return true; });
ipcMain.handle('scan:defaults', () => [app.getPath('music'), app.getPath('downloads'), app.getPath('documents'), app.getPath('desktop')].filter(p => fs.existsSync(p)));
ipcMain.handle('scan:run', (_e, roots, known) => scanForAudio(roots, known.map(k => k.toLowerCase())));
ipcMain.handle('scan:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Add a folder to scan', properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('save:dialog', async (_e, name, filters) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters });
  return r.canceled ? null : r.filePath;
});

function notify(title, body) { try { new Notification({ title, body, icon: path.join(__dirname, 'icon.png') }).show(); } catch { } }

function setupTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('MusicPilot AI');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open MusicPilot', click: () => { win.show(); win.focus(); } },
    { label: 'Run AUTOPILOT now', click: () => autopilot.tick().catch(() => { }) },
    { type: 'separator' },
    { label: 'Quit MusicPilot', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { win.show(); win.focus(); });
}

app.whenReady().then(() => {
  createWindow(); setupTray();
  const root = findLibraryRoot();
  if (root) {
    const changed = (what) => win && !win.isDestroyed() && win.webContents.send('autopilot:changed', what || '');
    pipeline.init({ root, userData: app.getPath('userData'), worker: workerhost, notify, onChange: changed, log: autopilot.log, settings: autopilot.settings });
    autopilot.start(root, { skipFile: (f) => !!(sunoDownloads && sunoDownloads.claims(f)), notify, onChange: changed, onNewSongs: () => pipeline.enqueuePending(), defaultRoots: [app.getPath('music'), app.getPath('downloads')] });
    if (process.env.MP_AUTOTEST) autoTest(root);
  }
  setupSuno(root);
  songmaker = createSongMaker({
    userData: app.getPath('userData'), getRoot: findLibraryRoot, pipeline: root ? pipeline : null, media, notify,
    log: (...a) => { try { if (root) autopilot.log(...a); } catch { } },
    onEvent: (ev) => { if (win && !win.isDestroyed()) win.webContents.send('song:event', ev); if (songHook) songHook(ev); },
  });
  if (process.env.MP_SONGTEST) songTest(process.env.MP_SONGTEST);
  if (process.env.MP_SUNOTEST) sunoTest(process.env.MP_SUNOTEST);
  const st = readSettings();
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: st.startWithWindows !== false, args: ['--hidden'] });
  setTimeout(async () => { const u = await updater.check(st.updateRepo ?? 'jonathan-longden/musicpilot'); if (u.state === 'available') notify('MusicPilot update available', `Version ${u.latest} is ready. Open Settings to download it.`); }, 15000);
});
app.on('before-quit', () => { quitting = true; try { songmaker && songmaker.stop(); } catch { } try { sunoWatcher && sunoWatcher.stop(); sunoDownloads && sunoDownloads.stop(); } catch { } });
app.on('window-all-closed', () => { });

// ---------- accounts ----------
const safe = (fn) => async (_event, ...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { const m = e && e.message === 'fetch failed' ? "Couldn't reach the sign-in server. Check your internet connection and try again." : (e && e.message) || String(e); return { ok: false, error: m }; } };
ipcMain.handle('acct:status', () => ({ youtube: { connected: youtube.isConnected(), ...youtube.info() }, tiktok: { connected: tiktok.isConnected(), ...tiktok.info() }, encryption: require('electron').safeStorage.isEncryptionAvailable() }));
ipcMain.handle('acct:ytConnect', safe((id, secret) => youtube.connect(String(id || '').trim(), String(secret || '').trim())));
ipcMain.handle('acct:ttConnect', safe((key, secret) => tiktok.connect(String(key || '').trim(), String(secret || '').trim())));
ipcMain.handle('acct:ttCreator', safe(async () => ({ info: await tiktok.userInfo() })));
ipcMain.handle('acct:test', safe(async (which) => ({ result: await autopilot.testUpload(which === 'youtube' ? 'youtube' : 'tiktok') })));
ipcMain.handle('fix:list', (_e, id) => autopilot.fixesFor(id));
ipcMain.handle('fix:apply', safe(async (id) => await autopilot.applyFixes(id)));
ipcMain.handle('acct:disconnect', (_e, which) => { (which === 'youtube' ? youtube : tiktok).disconnect(); return true; });
// ---------- autopilot ----------
ipcMain.handle('ap:overview', () => autopilot.overview());
ipcMain.handle('ap:settings', (_e, patch) => { const s = autopilot.saveSettings(patch); if ('startWithWindows' in patch && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!patch.startWithWindows, args: ['--hidden'] }); return s; });
ipcMain.handle('ap:plan', () => autopilot.buildPlan());
ipcMain.handle('ap:tick', safe(async () => { await autopilot.tick(); return {}; }));
ipcMain.handle('ap:post', safe(async (id) => autopilot.postNow(id)));
ipcMain.handle('ap:item', (_e, id, patch) => autopilot.updateItem(id, patch));
ipcMain.handle('ap:remove', (_e, songId) => autopilot.removeSong(songId));
ipcMain.handle('ap:scan', safe(async () => ({ inbox: await autopilot.scanNew([app.getPath('music'), app.getPath('downloads')]) })));
// ---------- media ----------
ipcMain.handle('media:master', safe(async (src, out) => ({ report: await media.master(src, out) })));
ipcMain.handle('media:toMp4', safe(async (src, out) => ({ file: await media.toMp4(src, out) })));
// ---------- app ----------
ipcMain.handle('app:settings', (_e, patch) => { const s = { ...readSettings(), ...(patch || {}) }; if (patch) writeSettings(s); return { ...s, version: app.getVersion() }; });
ipcMain.handle('app:update', async () => updater.check(readSettings().updateRepo ?? 'jonathan-longden/musicpilot'));
ipcMain.handle('app:openUpdate', (_e, u) => updater.open(u));

// ---------- make a song (local ACE-Step) ----------
ipcMain.handle('song:status', async () => songmaker.status());
ipcMain.handle('song:install', () => { songmaker.install().catch(() => { }); return true; });   // progress and errors arrive as song:event
ipcMain.handle('song:cancel', () => { songmaker.cancelInstall(); return true; });
ipcMain.handle('song:generate', safe(async (req) => ({ ...songmaker.generate({ ...req, artist: (() => { try { return autopilot.settings().artistName || readSettings().artistName || 'wilbous'; } catch { return readSettings().artistName || 'wilbous'; } })() }) })));
ipcMain.handle('song:another', safe(async (sidecar) => ({ ...songmaker.anotherVersion(sidecar) })));
ipcMain.handle('song:takes', () => { try { return songmaker.takes(); } catch { return []; } });

// developer / CI test: set up the engine, make one short take and let it go through the whole import (only when MP_SONGTEST is set)
async function songTest(out) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const logf = (o) => fs.appendFileSync(path.join(out, 'songtest.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
  fs.mkdirSync(out, { recursive: true });
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r)); await wait(2000);
    await win.webContents.executeJavaScript("go('song')"); await wait(6000);
    fs.writeFileSync(path.join(out, 'song_installing.png'), (await win.webContents.capturePage()).toPNG());
    let last = 0;
    await songmaker.install((p) => { if (Date.now() - last > 20000) { last = Date.now(); logf({ install: p.phase, label: p.label, done: p.done, total: p.total, speed: p.speed }); } });
    logf({ installed: await songmaker.status() });
    await win.webContents.executeJavaScript("go('song')"); await wait(4000);
    fs.writeFileSync(path.join(out, 'song_ready.png'), (await win.webContents.capturePage()).toPNG());
    let result = null; const done = new Promise((resolve) => { songHook = (ev) => { if (ev.type === 'take' || ev.type === 'failed') resolve(ev); }; });
    songmaker.generate({ title: 'CI Test Song', style: 'upbeat country, male vocals', lyrics: '[Verse]\nDriving down a dusty road tonight\nSinging every word I know by heart', duration: +(process.env.MP_TAKE_SECONDS || 12), artist: 'wilbous' });
    await wait(5000); await win.webContents.executeJavaScript("go('song')"); await wait(3000);
    fs.writeFileSync(path.join(out, 'song_generating.png'), (await win.webContents.capturePage()).toPNG());
    result = await done; logf({ take: result });
    if (result.type === 'take') {
      // wait for the library import (analysis, lyric timing, Song Doctor, artwork, videos)
      for (let i = 0; i < 360; i++) { const s = pipeline.status(); if (!s.running && !s.queued.length && i > 3) break; if (i % 6 === 0) logf({ pipeline: s.current }); await wait(5000); }
      const root = findLibraryRoot(); const lib = loadLibrary(root);
      const r = lib.report.find((x) => x.generated); logf({ library: r ? { id: r.id, title: r.title, generated: r.generated, folder: r.folder, files: r.files.map((f) => f.rel), doctor: readJSON(path.join(root, 'data', 'doctor', r.id + '.json'), null) } : null, inbox: readJSON(path.join(root, 'data', 'autopilot', 'new-songs.json'), []) });
      await win.webContents.executeJavaScript("location.reload()"); await wait(5000);
      await win.webContents.executeJavaScript("go('song')"); await wait(4000);
      fs.writeFileSync(path.join(out, 'song_done.png'), (await win.webContents.capturePage()).toPNG());
      if (r) { await win.webContents.executeJavaScript(`go('reports', '${r.id}')`); await wait(6000); fs.writeFileSync(path.join(out, 'song_in_library.png'), (await win.webContents.capturePage()).toPNG()); }
    }
  } catch (e) { logf({ error: String(e.stack || e), detail: e.detail || '' }); }
  logf({ finished: true }); quitting = true; songmaker.stop(); setTimeout(() => app.quit(), 3000);
}

// ---------- song doctor: one-click "Fix it" ----------
// Fixed copies go in a "MusicPilot fixed" folder: inside the song's library folder for library songs, otherwise next to
// the original. The original file is only read, never changed.
function fixTarget(file, songId) {
  let apArtist = ''; try { apArtist = autopilot.settings().artistName || ''; } catch { }
  const st = readSettings(); const o = { artist: (apArtist || st.artistName || 'wilbous').trim() || 'wilbous', outDir: path.join(path.dirname(file), 'MusicPilot fixed') };
  const root = findLibraryRoot(); if (!root || !songId) return o;
  const lib = loadLibrary(root); const r = lib.report.find((x) => x.id === songId); if (!r) return o;
  o.title = r.meta.display_title || r.title;
  if (r.folder) { o.outDir = path.join(r.folder, 'MusicPilot fixed'); const c = path.join(r.folder, 'artwork', 'cover_3000x3000.jpg'); if (fs.existsSync(c)) o.coverPath = c; }
  return o;
}
function saveFix(songId, result) {
  const root = findLibraryRoot(); if (!root || !songId) return;
  const slim = { ok: result.ok, skipped: !!result.skipped, lines: result.lines, needsYou: result.needsYou, worse: result.worse, files: result.files, fixed: result.fixed || new Date().toISOString() };
  try { fs.mkdirSync(path.join(root, 'data', 'doctor'), { recursive: true }); fs.writeFileSync(path.join(root, 'data', 'doctor', songId + '.json'), JSON.stringify(slim, null, 1)); } catch { }
  try { autopilot.log(songId, 'doctor', result.skipped ? 'nothing to fix' : result.ok ? 'fixed' : 'fix rejected', (result.lines || []).join(' | ')); } catch { }
}
const slimCheck = (c) => ({ issues: c.issues, fixable: c.fixable, loudness: c.loudness, info: c.info, tags: c.tags, cover: { w: c.cover.w, h: c.cover.h, from: c.cover.from } });
ipcMain.handle('doc:check', safe(async (file, songId) => ({ report: slimCheck(await doctor.check(file, fixTarget(file, songId))) })));
ipcMain.handle('doc:fix', safe(async (file, songId) => { const res = await doctor.fix(file, fixTarget(file, songId)); saveFix(songId, res); return { result: { ...res, before: res.before && slimCheck(res.before), after: res.after && slimCheck(res.after) } }; }));
ipcMain.handle('doc:last', (_e, songId) => { const root = findLibraryRoot(); return root ? readJSON(path.join(root, 'data', 'doctor', songId + '.json'), null) : null; });
ipcMain.handle('doc:already', (_e, file, songId) => { const j = doctor.alreadyFixed(file, fixTarget(file, songId).outDir); return j ? { ok: true, already: true, lines: j.lines, needsYou: j.needsYou, files: j.files, fixed: j.fixed } : null; });
ipcMain.handle('doc:folder', (_e, dir) => doctor.listAudio(dir).map((p) => ({ path: p, name: path.basename(p), size: fs.statSync(p).size })));
ipcMain.handle('doc:pickFolder', async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose a folder of songs to fix', properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; });

// ---------- Suno page + Suno inbox ----------
// The Suno page shows suno.com in its own saved session. Files he downloads there are saved into the Suno inbox;
// the inbox watcher imports every song that lands there (from the Suno page or from anything else) exactly once.
function sunoInboxDir() { return process.env.MP_SUNO_INBOX || path.join(app.getPath('music'), 'MusicPilot', 'Suno inbox'); }
function sunoSend(ev) { if (win && !win.isDestroyed()) win.webContents.send('suno:event', ev); if (sunoHook) try { sunoHook(ev); } catch { } }
function setupSuno(root) {
  const dir = sunoInboxDir(); try { fs.mkdirSync(dir, { recursive: true }); } catch { }
  const lg = (kind, event, detail) => { try { if (root) autopilot.log('suno', kind, event, detail); } catch { } };
  sunoCatcher = createCatcher({
    inboxDir: dir, log: lg,
    onStarted: (i) => sunoSend({ type: 'downloading', ...i }),
    onSaved: (i) => {
      const what = i.kind === 'image' ? `the cover for ${i.title}` : i.kind === 'video' ? `the video for ${i.title}` : i.title;
      sunoRecent.unshift({ ...i, at: new Date().toISOString() }); sunoRecent.length = Math.min(sunoRecent.length, 12);
      sunoSend({ type: 'saved', ...i, message: `Got ${what} from Suno` });
      if (!win || !win.isFocused()) notify(`Got ${what} from Suno`, i.kind === 'audio' ? 'Saved in your Suno inbox. MusicPilot is adding it to your library.' : 'Saved in your Suno inbox.');
      if (sunoWatcher) sunoWatcher.kick();
    },
    onFailed: (i) => sunoSend({ type: 'failed', ...i, message: i.state === 'cancelled' ? `Download of ${i.title} was cancelled` : `Download of ${i.title} did not finish (${i.state})` }),
  });
  sunoCatcher.attach(require('electron').session.fromPartition(require('./services/suno/view').PARTITION));   // only the Suno page's own session
  if (!root) return;   // no library yet: downloads are still saved; they are imported once the library is set up and the app restarts
  sunoWatcher = createInboxWatcher({
    dir, statePath: path.join(root, 'data', 'autopilot', 'suno-inbox.json'), isPending: (f) => sunoCatcher.isPending(f), log: lg,
    onSong: (info) => {
      const fromPage = sunoRecent.some((r) => !r.browser && r.file.toLowerCase() === info.file.toLowerCase());
      const res = pipeline.importSuno(info.file, { ...info, source: fromPage ? 'suno-page' : sunoFromBrowser.has(info.file.toLowerCase()) ? 'suno-browser' : 'inbox' });
      if (res) sunoSend({ type: 'imported', file: info.file, title: info.title || path.basename(info.file, path.extname(info.file)), lyrics: !!info.lyrics, already: !!res.already });
      return res;
    },
  }).start();
  sunoRoot = root; startBrowserMode();
}
// "Use Suno in my browser" (Google refuses sign-in inside apps): catch new songs in his Downloads folder instead
function startBrowserMode() {
  try { sunoDownloads && sunoDownloads.stop(); } catch { } sunoDownloads = null;
  const bm = readSettings().sunoBrowser;
  if (!bm || !bm.on || !sunoRoot) return;
  const { createDownloadsCatcher } = require('./services/suno/downloads');
  sunoDownloads = createDownloadsCatcher({
    downloadsDir: process.env.MP_DOWNLOADS || app.getPath('downloads'), inboxDir: sunoInboxDir(), since: bm.since,
    statePath: path.join(sunoRoot, 'data', 'autopilot', 'suno-downloads.json'), log: (k, e, d) => { try { autopilot.log('suno', k, e, d); } catch { } },
    onCopied: (i) => {
      sunoFromBrowser.add(i.file.toLowerCase());
      sunoRecent.unshift({ ...i, at: new Date().toISOString(), browser: true }); sunoRecent.length = Math.min(sunoRecent.length, 12);
      sunoSend({ type: 'saved', ...i, message: `Got ${i.title} from Suno (your browser)` });
      if (!win || !win.isFocused()) notify(`Got ${i.title} from Suno`, 'Found in your Downloads and copied to your Suno inbox. MusicPilot is adding it to your library.');
      if (sunoWatcher) sunoWatcher.kick();
    },
  }).start();
}
ipcMain.handle('suno:browserMode', async (_e, on) => {
  const st = readSettings(); const cur = st.sunoBrowser || {};
  // the start time only moves when it is switched on, so nothing older in Downloads is ever picked up
  st.sunoBrowser = on ? { on: true, since: cur.on ? cur.since : new Date().toISOString() } : { on: false };
  writeSettings(st); startBrowserMode();
  if (on && !process.env.MP_SUNOTEST) shell.openExternal('https://suno.com/create').catch(() => { });
  return { ...st.sunoBrowser, downloads: process.env.MP_DOWNLOADS || app.getPath('downloads'), active: !!sunoDownloads };
});
function sunoView() {
  if (!sunoPage) {
    const { createSunoPage } = require('./services/suno/view');
    sunoPage = createSunoPage({ win, catcher: null, onState: (st) => sunoSend({ type: 'state', ...st }), log: (k, e, d) => { try { autopilot.log('suno', k, e, d); } catch { } } });
  }
  return sunoPage;
}
ipcMain.handle('suno:show', (_e, b) => sunoView().show(b));
ipcMain.handle('suno:hide', () => { if (sunoPage) sunoPage.hide(); return true; });
ipcMain.handle('suno:nav', (_e, cmd) => sunoView().nav(String(cmd)));
ipcMain.handle('suno:info', () => ({ browser: readSettings().sunoBrowser || { on: false }, downloads: process.env.MP_DOWNLOADS || app.getPath('downloads'), inbox: sunoInboxDir(), recent: sunoRecent.slice(0, 6), watching: !!sunoWatcher, page: sunoPage ? sunoPage.state() : null }));
ipcMain.handle('suno:openInbox', () => { fs.mkdirSync(sunoInboxDir(), { recursive: true }); return shell.openPath(sunoInboxDir()); });

// developer / CI test (only when MP_SUNOTEST is set): a real download in the Suno page's own session (from a local test
// server, since CI can't sign in to Suno), plus a song copied into the Suno inbox with a lyrics .txt next to it; both go
// through the whole import (measuring, lyric timing, Song Doctor, artwork, videos). The inbox files must stay unchanged.
async function sunoTest(out) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const crypto = require('crypto'); const http = require('http');
  const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } };
  const logf = (o) => fs.appendFileSync(path.join(out, 'sunotest.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
  const shot = async (n) => {
    try { fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (e) { logf({ shot: n, error: String(e) }); }
    // the Suno page is a separate view on top of the window: capture it too
    try { const wc = sunoPage && sunoPage.isVisible() && sunoPage.webContents(); if (wc) fs.writeFileSync(path.join(out, n + '_view.png'), (await wc.capturePage()).toPNG()); } catch (e) { logf({ shot: n + '_view', error: String(e) }); }
  };
  fs.mkdirSync(out, { recursive: true });
  let server = null;
  try {
    const wav = process.env.MP_SUNOTEST_WAV; if (!wav || !fs.existsSync(wav)) throw new Error('MP_SUNOTEST_WAV missing');
    await new Promise((r) => win.webContents.once('did-finish-load', r)); await wait(2000);
    sunoHook = (ev) => { if (ev.type !== 'state') logf({ event: ev }); };
    await win.webContents.executeJavaScript("go('suno')"); await wait(12000); await shot('suno_page');
    logf({ page: sunoPage ? sunoPage.state() : null });
    // 1) a download in the Suno session -> will-download -> Suno inbox
    server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Disposition': 'attachment; filename="CI_Suno_Song_3f2a9c1e-1b2c-4d5e-8f90-1234567890ab.wav"', 'Content-Length': fs.statSync(wav).size }); fs.createReadStream(wav).pipe(res); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    require('electron').session.fromPartition(require('./services/suno/view').PARTITION).downloadURL(`http://127.0.0.1:${server.address().port}/song.wav`);
    // 2) a song saved into the inbox by something else, written in pieces, with its lyrics next to it
    const dir = sunoInboxDir(); const drop = path.join(dir, 'Inbox Drop Test.wav');
    fs.writeFileSync(path.join(dir, 'Inbox Drop Test.txt'), 'Title: Inbox Drop Test\nStyle: upbeat country\nLyrics:\n[Verse]\nDriving down a dusty road tonight\nSinging every word I know by heart');
    fs.writeFileSync(path.join(dir, 'ignore me.pdf'), 'not audio');
    const buf = fs.readFileSync(wav); const n = 6;
    for (let i = 0; i < n; i++) { fs.appendFileSync(drop, buf.subarray(Math.floor(i * buf.length / n), Math.floor((i + 1) * buf.length / n))); await wait(700); }
    // 3) "Use Suno in my browser": switched on, then a song arrives in Downloads (an older file there must be left alone)
    if (process.env.MP_DOWNLOADS) {
      const dl = process.env.MP_DOWNLOADS; fs.mkdirSync(dl, { recursive: true });
      const old = path.join(dl, 'Old Download.wav'); fs.copyFileSync(wav, old); const past = new Date(Date.now() - 86400e3); fs.utimesSync(old, past, past);
      await wait(2500);
      const st = readSettings(); st.sunoBrowser = { on: true, since: new Date().toISOString() }; writeSettings(st); startBrowserMode();
      await wait(500);
      const bs = path.join(dl, 'Browser_Song.wav'); for (let i = 0; i < n; i++) { fs.appendFileSync(bs, buf.subarray(Math.floor(i * buf.length / n), Math.floor((i + 1) * buf.length / n))); await wait(500); }
      fs.writeFileSync(path.join(dl, 'Browser_Song.txt'), 'Lyrics:\nOne more song from the browser\nCaught and copied safe and sound');
      logf({ browserMode: readSettings().sunoBrowser });
    }
    const want = process.env.MP_DOWNLOADS ? 3 : 2;
    const caught = path.join(dir, 'CI Suno Song.wav');
    const before = { caught: null, drop: sha(drop) };
    let done = false;
    for (let i = 0; i < 540 && !done; i++) {
      await wait(5000);
      if (!before.caught && fs.existsSync(caught) && !sunoCatcher.isPending(caught)) before.caught = sha(caught);
      const inbox = readJSON(path.join(findLibraryRoot(), 'data', 'autopilot', 'new-songs.json'), []);
      const mine = inbox.filter((e) => e.sunoInfo);
      if (i % 6 === 0) logf({ pipeline: pipeline.status().current, entries: mine.map((e) => ({ title: e.title, status: e.status, step: e.step })) });
      done = mine.length >= want && mine.every((e) => ['done', 'error', 'duplicate'].includes(e.status)) && !pipeline.status().running;
    }
    const root = findLibraryRoot(); const lib = loadLibrary(root);
    const rows = lib.report.filter((r) => r.suno).map((r) => ({ id: r.id, title: r.title, device_path: r.device_path, lufs: r.lufs, lyrics_source: r.lyrics_source, suno: r.suno, files: r.files.map((f) => f.rel), artist: r.meta.artist, lyrics: (r.lyricsDoc.lines || []).map((l) => l.text), doctor: readJSON(path.join(root, 'data', 'doctor', r.id + '.json'), null) }));
    logf({ downloads: process.env.MP_DOWNLOADS ? fs.readdirSync(process.env.MP_DOWNLOADS) : null, library: rows, inbox: readJSON(path.join(root, 'data', 'autopilot', 'new-songs.json'), []).filter((e) => e.sunoInfo), files: fs.readdirSync(dir),
      originals: { caught: { before: before.caught, after: sha(caught) }, drop: { before: before.drop, after: sha(drop) } }, watcherState: readJSON(path.join(root, 'data', 'autopilot', 'suno-inbox.json'), null) });
    await win.webContents.executeJavaScript("location.reload()"); await wait(5000);
    await win.webContents.executeJavaScript("go('suno')"); await wait(4000); await shot('suno_after');
    await win.webContents.executeJavaScript("go('autopilot')"); await wait(4000); await shot('suno_autopilot');
    if (rows[0]) { await win.webContents.executeJavaScript(`go('reports', '${rows[0].id}')`); await wait(5000); await shot('suno_in_library'); }
  } catch (e) { logf({ error: String(e.stack || e) }); }
  try { server && server.close(); } catch { }
  logf({ finished: true }); quitting = true; setTimeout(() => app.quit(), 2000);
}
