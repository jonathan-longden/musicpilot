// Bundled ffmpeg: tags, loudness, release masters (FLAC, -14 LUFS / -1 dBTP), video conversion.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function ffmpegPath() {
  if (process.env.MP_FFMPEG) return process.env.MP_FFMPEG;     // tests / CI: use a specific ffmpeg
  if (process.platform !== 'win32') return 'ffmpeg';
  const packed = path.join(process.resourcesPath || '', 'ffmpeg.exe');
  return fs.existsSync(packed) ? packed : path.join(__dirname, '..', '..', 'vendor', 'ffmpeg.exe');
}

function run(args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', ...args], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve({ out, err }) : reject(new Error('ffmpeg failed: ' + err.split('\n').filter(Boolean).slice(-2).join(' '))));
  });
}

// All container tags (MP3 ID3, FLAC, WAV, M4A) via ffmetadata, incl. multi-line lyrics.
async function tags(file) {
  const { out } = await run(['-v', 'error', '-i', file, '-f', 'ffmetadata', '-']);
  const t = {}; let key = null;
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (!key) { if (!line || line.startsWith(';') || line.startsWith('[')) continue; const m = line.match(/^((?:\\.|[^=])+)=(.*)$/); if (!m) continue; key = m[1].replace(/\\(.)/g, '$1').toLowerCase(); line = m[2]; t[key] = ''; }
    const cont = /(^|[^\\])(\\\\)*\\$/.test(line);
    t[key] += line.replace(/\\$/, '').replace(/\\(.)/g, '$1') + (cont ? '\n' : '');
    if (!cont) key = null;
  }
  return t;
}

function suno(t) {
  const c = t.comment || t.comm || '';
  const m = c.match(/created=([0-9T:\-\.Z]+)/i), id = c.match(/id=([0-9a-f-]{20,})/i);
  return { isSuno: /suno/i.test(c), created: m ? m[1] : null, id: id ? id[1] : null };
}

async function loudness(file, pre = '') {
  const { err } = await run(['-i', file, '-af', (pre ? pre + ',' : '') + 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-']);
  const j = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
  const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return { ...j, duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : null };
}

// Two-pass EBU R128 master -> 16-bit 44.1 kHz FLAC (RouteNote accepts FLAC or 320k MP3, not WAV).
async function master(src, outFlac, pre = '') {
  const m = await loudness(src, pre);
  const ln = `loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  fs.mkdirSync(path.dirname(outFlac), { recursive: true });
  await run(['-y', '-i', src, '-af', (pre ? pre + ',' : '') + ln + ',aresample=44100', '-ar', '44100', '-sample_fmt', 's16', '-c:a', 'flac', '-map_metadata', '-1', outFlac]);
  const after = await loudness(outFlac);
  return { before: { lufs: +m.input_i, tp: +m.input_tp }, after: { lufs: +after.input_i, tp: +after.input_tp } };
}

async function toMp4(src, out) {
  await run(['-y', '-i', src, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', out]);
  return out;
}

module.exports = { run, tags, suno, loudness, master, toMp4, ffmpegPath };
