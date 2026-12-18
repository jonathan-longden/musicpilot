// Loads a catalogue file into the phone app (phone-sized Chromium) and walks through the screens.
// Uses MP_CATALOGUE=path/to/file.mpcat if given, otherwise builds a small made-up catalogue (no real songs in the repo).
const { chromium, devices } = require('playwright');
const http = require('http'); const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFileSync } = require('child_process');
const fflate = require('fflate');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, ''));
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' }); res.end(d); });
}).listen(0);
const shots = process.env.SHOTS || path.join(root, 'test', 'shots');

function fakeCatalogue() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mpcat-'));
  const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'color=c=0x553399:s=300x300', '-frames:v', '1', path.join(tmp, 'a.jpg'));
  ff('-f', 'lavfi', '-i', 'sine=f=330:d=20', '-c:a', 'libmp3lame', '-b:a', '128k', path.join(tmp, 'a.mp3'));
  const song = (id, rank, score, tier, extra = {}) => ({ id, rank, title: 'Test Song ' + rank, score, tier, verdict: 'Made-up test song.', summary: 'Test.', genre: 'Pop', mood: 'Bright', audience: 'Everyone', tempo: 120, key: 'C major', duration: 20, lufs: -14, tech: 40, art: 40,
    technical: { loudness: 5, peaks: 5 }, why: { loudness: '-14 LUFS', peaks: '-1 dBTP' }, artistic: { lyrics: 8, hook: 7 }, strengths: ['Hook'], weaknesses: ['Short'], improvements: ['Extend'],
    hooks: { '30s': { start: 0, end: 20 }, '15s': { start: 2, end: 17 } }, accent: '#ff5a4e', lyricsSource: 'artist', lines: [{ s: 1, e: 4, t: 'First line' }, { s: 4, e: 8, t: 'Second line' }], clips: [], social: {}, release: null, ...extra });
  const data = { songs: [song('one', 1, 86, 'Release-ready'), song('two', 2, 63, 'Not ready', { rewrite: { title: 'Test Song 2', style: 'pop, 120 bpm', why: ['Better story'], lyrics: '[Verse]\nNew words here\n\n[End]' } })],
    actions: [{ text: 'Check the new lyrics' }], needs: [{ item: 'Nothing', why: 'Test' }], pipeline: [{ stage: 'Analysis', status: 'done' }], updated: '2026-12-18T08:00:00Z' };
  const img = fs.readFileSync(path.join(tmp, 'a.jpg')), mp3 = fs.readFileSync(path.join(tmp, 'a.mp3'));
  const zip = fflate.zipSync({ 'data.json': fflate.strToU8(JSON.stringify(data)), 'media/one.jpg': img, 'media/one.mp3': mp3, 'media/two.jpg': img, 'media/two.mp3': mp3 });
  const f = path.join(tmp, 'Test catalogue.mpcat'); fs.writeFileSync(f, zip); return f;
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const pack = process.env.MP_CATALOGUE || fakeCatalogue();
  const b = await chromium.launch(); const c = await b.newContext({ ...devices['Pixel 7'] }); const p = await c.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  const shot = (n, full) => p.screenshot({ path: path.join(shots, n + '.png'), fullPage: !!full });
  await p.goto(`http://localhost:${server.address().port}/www/index.html`); await p.waitForTimeout(800);
  await shot('c1-empty');
  await p.setInputFiles('#catPick', pack);
  await p.waitForSelector('.row', { timeout: 120000 }); await p.waitForTimeout(600);
  await shot('c2-songs');
  const rows = await p.$$eval('.row', (r) => r.length);
  const last = await p.$$eval('.row', (r) => r[r.length - 1].getAttribute('href'));
  await p.goto(p.url().replace(/#.*$/, '') + last); await p.waitForTimeout(800); await shot('c3-song');
  const hasRewrite = await p.$('.rw') !== null;
  if (hasRewrite) { await p.evaluate(() => { const r = document.querySelector('.rw'); document.querySelector('#sheet').scrollTop = r.offsetTop - 60; }); await p.waitForTimeout(300); await shot('c4-newlyrics'); }
  await p.click('#pb'); await p.waitForTimeout(1500);
  const playing = await p.evaluate(() => !document.querySelector('#au').paused && document.querySelector('#au').currentTime > 0);
  await p.click('#tabTodo'); await p.waitForTimeout(600); await shot('c5-todo');
  await p.click('#tabFix'); await p.waitForTimeout(600); await shot('c6-fix');
  const fixVisible = await p.isVisible('#addBtn');
  await p.click('#tabSongs'); await p.waitForTimeout(400);
  console.log({ rows, hasRewrite, playing, fixVisible, errors: errs });
  await b.close(); server.close();
  if (!rows || !fixVisible || !playing || errs.length) { console.error('FAILED'); process.exit(1); }
  console.log('PASS');
})().catch((e) => { console.error(e); process.exit(1); });
