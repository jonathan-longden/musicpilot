// MusicPilot for Android: the same Song Doctor as the Windows app (doctor-core.js), running on ffmpeg.wasm inside the phone.
// Files live in ffmpeg's in-memory file system while a song is being fixed: /in (the picked song) and /out (new files).
import { FFmpeg } from './vendor/ffmpeg/index.js';

let ffmpeg = null, loading = null;
let chain = Promise.resolve();
const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => { }); return p; };   // one ffmpeg job at a time
let logs = [], onLog = null;

export async function load() {
  if (ffmpeg) return;
  if (!loading) loading = (async () => {
    const f = new FFmpeg();
    f.on('log', ({ type, message }) => { logs.push({ type, message }); if (onLog) onLog(message); });
    await f.load({ coreURL: new URL('./vendor/core/ffmpeg-core.js', import.meta.url).href, wasmURL: new URL('./vendor/core/ffmpeg-core.wasm', import.meta.url).href });
    ffmpeg = f;
  })();
  return loading;
}

const posix = {
  join: (...a) => a.filter(Boolean).join('/').replace(/\/+/g, '/'),
  dirname: (p) => p.replace(/\/[^/]*$/, '') || '/',
  basename: (p, ext) => { const b = p.replace(/^.*\//, ''); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; },
  extname: (p) => { const m = p.replace(/^.*\//, '').match(/\.[^.]*$/); return m ? m[0] : ''; },
  resolve: (p) => p,
};
let tmpN = 0;
const exec = (args) => serial(async () => { logs = []; // (the log level sticks between runs in ffmpeg.wasm, so it is reset every time)
  const code = await ffmpeg.exec(['-hide_banner', '-nostdin', '-loglevel', 'info', ...args]); return { code, logs }; });

async function exists(p) {
  try { const items = await ffmpeg.listDir(posix.dirname(p)); return items.some((x) => x.name === posix.basename(p)); } catch { return false; }
}
async function mkdir(p) {
  let cur = '';
  for (const part of p.split('/').filter(Boolean)) { cur += '/' + part; if (!(await exists(cur))) await ffmpeg.createDir(cur).catch(() => { }); }
}

export const io = {
  path: posix,
  soxr: false,
  async ff(args) { const { code, logs } = await exec(args); return { code, err: logs.map((l) => l.message).join('\n') }; },
  async ffOut(args) {
    if (args[args.length - 1] === '-') {
      const out = `/tmp/out-${++tmpN}.txt`;
      await mkdir('/tmp');
      const { code } = await exec([...args.slice(0, -1), '-y', out]);
      if (code !== 0) return '';
      const data = await ffmpeg.readFile(out, 'utf8'); await ffmpeg.deleteFile(out).catch(() => { });
      return typeof data === 'string' ? data : new TextDecoder().decode(data);
    }
    const { logs } = await exec(args); return logs.filter((l) => l.type === 'stdout').map((l) => l.message).join('\n');
  },
  // decode to float stereo 44.1 kHz one minute at a time (keeps phone memory low), hand it over in chunks
  async pcm(file, onChunk) {
    await mkdir('/tmp');
    const SEG = 60;
    for (let t = 0; ; t += SEG) {
      const out = `/tmp/pcm-${++tmpN}.raw`;
      const { code, logs } = await exec(['-v', 'error', '-i', file, '-map', '0:a:0', '-ss', String(t), '-t', String(SEG), '-ac', '2', '-ar', '44100', '-f', 'f32le', '-y', out]);
      if (code !== 0) throw new Error('Could not read the audio: ' + logs.map((l) => l.message).join(' ').slice(-200));
      const data = await ffmpeg.readFile(out); await ffmpeg.deleteFile(out).catch(() => { });
      const bytes = data.byteLength - (data.byteLength % 8);
      if (bytes) onChunk(new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + bytes)));
      if (bytes < SEG * 44100 * 8 - 8) break;   // last segment
    }
  },
  // ffmpeg.wasm stops before filters print their end-of-file summary, so read ebur128's running values instead:
  // the last per-frame line holds the integrated loudness (I), loudness range (LRA) and the highest true peak (TPK).
  async loudness(file) {
    const { code, logs } = await exec(['-i', file, '-map', '0:a:0', '-af', 'aresample=44100,ebur128=peak=true:framelog=info', '-f', 'null', '-']);
    const text = logs.map((l) => l.message).join('\n');
    if (code !== 0 || !/\bI:\s*(-?[\d.]+|-inf) LUFS/.test(text)) throw new Error('Could not measure loudness');
    const lastNum = (re) => { const all = [...text.matchAll(re)]; if (!all.length) return null; const v = all[all.length - 1][1]; return v === '-inf' ? -70 : +v; };
    const I = lastNum(/\bI:\s*(-?[\d.]+|-inf) LUFS/g), lra = lastNum(/\bLRA:\s*(-?[\d.]+) LU\b/g);
    // true peak: the summary's "Peak:" line, else the running TPK on the last frame line
    let tp = lastNum(/\bPeak:\s*(-?[\d.]+|-inf) dBFS/g);
    if (tp == null) { const t = [...text.matchAll(/TPK:\s*(-?[\d.]+|-inf)\s+(-?[\d.]+|-inf)/g)].pop(); tp = t ? Math.max(...t.slice(1).map((x) => x === '-inf' ? -70 : +x)) : -70; }
    return { lufs: I < -69 ? -70 : I, tp, lra: lra ?? 0 };
  },
  exists,
  mkdir,
  rm: async (p) => { await ffmpeg.deleteFile(p).catch(() => { }); },
  copy: async (a, b) => { await ffmpeg.writeFile(b, await ffmpeg.readFile(a)); },
  writeText: async (p, s) => { await ffmpeg.writeFile(p, s); },
};

export const doctor = () => self.MPDoctorCore.createDoctor(io);

// put a picked song into the in-memory file system; returns its path there
export async function addFile(file) {
  await load(); await mkdir('/in');
  const name = file.name.replace(/[\/\\]/g, '_');
  const p = '/in/' + name;
  await ffmpeg.writeFile(p, new Uint8Array(await file.arrayBuffer()));
  return p;
}
export const readFile = (p) => ffmpeg.readFile(p);
export const removeFile = (p) => ffmpeg.deleteFile(p).catch(() => { });
export const setLogListener = (fn) => { onLog = fn; };
