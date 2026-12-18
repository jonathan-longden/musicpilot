// Song Doctor for the Windows app: the shared core (doctor-core.js) wired to the bundled ffmpeg and the local disk.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const media = require('./media');
const { createDoctor } = require('./doctor-core');

const AUDIO_EXT = ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.wma'];
const missing = (e) => e.code === 'ENOENT' ? new Error('ffmpeg is missing. Reinstall MusicPilot to put it back.') : e;
const io = {
  path,
  ff(args, { maxErr = 4e6 } = {}) {
    return new Promise((resolve, reject) => {
      const p = spawn(media.ffmpegPath(), ['-hide_banner', '-nostdin', ...args], { windowsHide: true });
      let err = '';
      p.stderr.on('data', (d) => { err += d; if (err.length > maxErr) err = err.slice(-maxErr / 2); });
      p.stdout.on('data', () => { });
      p.on('error', (e) => reject(missing(e)));
      p.on('close', (code) => resolve({ code, err }));
    });
  },
  ffOut(args) {
    return new Promise((resolve, reject) => {
      const p = spawn(media.ffmpegPath(), ['-hide_banner', '-nostdin', ...args], { windowsHide: true });
      let out = ''; p.stdout.on('data', (d) => out += d); p.stderr.on('data', () => { }); p.on('error', (e) => reject(missing(e))); p.on('close', () => resolve(out));
    });
  },
  pcm(file, onChunk) {
    return new Promise((resolve, reject) => {
      const p = spawn(media.ffmpegPath(), ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '2', '-ar', '44100', '-f', 'f32le', '-'], { windowsHide: true });
      let rest = Buffer.alloc(0), err = '';
      p.stdout.on('data', (chunk) => {
        const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
        const whole = Math.floor(buf.length / 8) * 8;
        const copy = Buffer.from(buf.subarray(0, whole));   // aligned copy for the Float32Array view
        onChunk(new Float32Array(copy.buffer, copy.byteOffset, whole / 4));
        rest = buf.subarray(whole);
      });
      p.stderr.on('data', (d) => err += d);
      p.on('error', (e) => reject(missing(e)));
      p.on('close', (code) => code === 0 ? resolve() : reject(new Error('Could not read the audio: ' + err.slice(-200))));
    });
  },
  exists: async (p) => fs.existsSync(p),
  mkdir: async (p) => { fs.mkdirSync(p, { recursive: true }); },
  rm: async (p) => { fs.rmSync(p, { force: true }); },
  copy: async (a, b) => { fs.copyFileSync(a, b); },
  writeText: async (p, s) => { fs.writeFileSync(p, s); },
};
const core = createDoctor(io);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Fix-all helper: songs in a folder (not inside "MusicPilot fixed" output folders).
function listAudio(dir, depth = 0, out = []) {
  if (depth > 4) return out;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.') || /^MusicPilot fixed$/i.test(e.name) || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listAudio(p, depth + 1, out);
    else if (AUDIO_EXT.includes(path.extname(e.name).toLowerCase())) { try { if (fs.statSync(p).size > 100 * 1024) out.push(p); } catch { } }
  }
  return out;
}
// true if this song already has a successful fix in outDir that is newer than the original
function alreadyFixed(file, outDir) {
  try {
    const st = fs.statSync(file).mtimeMs;
    for (const f of fs.readdirSync(outDir).filter((x) => / - fix report\.json$/.test(x))) {
      const j = JSON.parse(fs.readFileSync(path.join(outDir, f), 'utf8'));
      if (j.ok && same(j.file, file) && new Date(j.fixed).getTime() > st && fs.existsSync(j.files.wav)) return j;
    }
  } catch { }
  return null;
}

module.exports = { ...core, listAudio, alreadyFixed };
