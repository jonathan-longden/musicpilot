// Runs the phone app's page in Chromium (phone-sized), adds test songs, presses Fix all and checks the results.
const { chromium, devices } = require('playwright');   // npm i playwright (installed by CI)
const http = require('http'); const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'www/index.html');
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' }); res.end(d); });
}).listen(0);
const shots = process.env.SHOTS || path.join(root, 'test', 'shots');
(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const b = await chromium.launch(); const c = await b.newContext({ ...devices['Pixel 7'] }); const p = await c.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(`http://localhost:${server.address().port}/www/index.html#fix`);
  await p.waitForTimeout(800); await p.screenshot({ path: path.join(shots, '1-start.png') });
  const files = (process.argv[2] || 'neon_rain.mp3,quiet.wav').split(',').map((f) => path.join(root, 'test', 'fixtures', f));
  await p.setInputFiles('#pick', files);
  await p.waitForFunction(() => window.__mp.songs.every((s) => s.state === 'checked' || s.state === 'error'), null, { timeout: 300000 });
  await p.screenshot({ path: path.join(shots, '2-checked.png') });
  const t0 = Date.now();
  await p.click('#fixAll');
  await p.waitForFunction(() => window.__mp.songs.every((s) => ['fixed', 'fine', 'rejected', 'error'].includes(s.state)), null, { timeout: 900000 });
  const secs = (Date.now() - t0) / 1000;
  await p.screenshot({ path: path.join(shots, '3-fixed.png'), fullPage: true });
  const res = await p.evaluate(() => window.__mp.songs.map((s) => ({ name: s.file.name, state: s.state, error: s.error, lines: s.result && s.result.lines, saved: s.saved && s.saved.map((f) => f.name), after: s.result && s.result.after && { lufs: s.result.after.loudness.lufs, tp: s.result.after.loudness.tp } })));
  console.log(JSON.stringify(res, null, 1)); console.log('fix all took', secs.toFixed(1), 's'); console.log('page errors:', errs);
  await b.close(); server.close();
  const bad = res.filter((r) => r.state !== 'fixed' || !r.after || Math.abs(r.after.lufs + 14) > 0.6 || r.after.tp > -1);
  if (bad.length || errs.length) { console.error('FAILED', bad, errs); process.exit(1); }
  console.log('PASS');
})().catch((e) => { console.error(e); process.exit(1); });
