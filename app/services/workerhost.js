// Runs jobs in a hidden browser window (ui/worker.html): speech recognition and video frame drawing.
const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');

let win = null, ready = null, seq = 0;
const jobs = new Map(), streams = new Map();

ipcMain.on('worker:done', (_e, { id, result, error }) => { const j = jobs.get(id); if (!j) return; jobs.delete(id); if (error) j.reject(new Error(error)); else j.resolve(result); });
ipcMain.on('worker:progress', (_e, { id, p }) => { const j = jobs.get(id); if (j && j.onProgress) try { j.onProgress(p); } catch { } });
ipcMain.handle('worker:frames', async (_e, stream, list) => {
  const s = streams.get(stream); if (!s) throw new Error('video stream closed');
  for (const b of list) {
    if (s.destroyed || s.writableEnded) return false;   // ffmpeg already has all it needs (audio ended): drop the rest
    if (!s.write(Buffer.from(b))) await new Promise((r) => { s.once('drain', r); s.once('close', r); s.once('error', r); });
  }
  return true;
});

function ensure() {
  if (win && !win.isDestroyed()) return ready;
  win = new BrowserWindow({
    show: false, width: 480, height: 320, skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'worker-preload.js'), contextIsolation: true, nodeIntegration: false, webSecurity: false, backgroundThrottling: false },
  });
  ready = new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('worker did not start')), 60000);
    ipcMain.once('worker:ready', () => { clearTimeout(t); res(); });
  });
  win.on('closed', () => { win = null; for (const j of jobs.values()) j.reject(new Error('worker stopped')); jobs.clear(); });
  win.webContents.on('render-process-gone', () => { try { win && win.destroy(); } catch { } });
  win.loadFile(path.join(__dirname, '..', 'ui', 'worker.html'));
  return ready;
}

async function run(job, onProgress) {
  await ensure();
  const id = 'j' + (++seq); job.id = id;
  return new Promise((resolve, reject) => { jobs.set(id, { resolve, reject, onProgress }); win.webContents.send('worker:job', job); });
}
const openStream = (name, writable) => streams.set(name, writable);
const closeStream = (name) => streams.delete(name);
function close() { try { if (win && !win.isDestroyed()) win.destroy(); } catch { } win = null; }

module.exports = { run, openStream, closeStream, close };
