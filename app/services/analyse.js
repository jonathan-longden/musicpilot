// Measured analysis for a new song: energy curve, tempo, technical checks and the best 30 s / 15 s sections.
// Everything is measured from the audio with the bundled ffmpeg; nothing here is a judgement of the song's quality.
const media = require('./media');
const { spawn } = require('child_process');

const SR = 22050;
function decode(file, sr = SR, channels = 1) {
  return new Promise((resolve, reject) => {
    const p = spawn(media.ffmpegPath(), ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-ac', String(channels), '-ar', String(sr), '-f', 'f32le', '-'], { windowsHide: true });
    const parts = []; let err = '';
    p.stdout.on('data', (d) => parts.push(d)); p.stderr.on('data', (d) => err += d);
    p.on('error', reject);
    p.on('close', (c) => { if (c !== 0) return reject(new Error('could not decode audio: ' + err.slice(-200))); const b = Buffer.concat(parts); resolve(new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4))); });
  });
}

function energy1s(x, sr = SR) {
  const out = [];
  for (let i = 0; i + sr <= x.length + sr / 2; i += sr) { let s = 0; const end = Math.min(x.length, i + sr); for (let k = i; k < end; k++) s += x[k] * x[k]; out.push(+(10 * Math.log10(s / Math.max(1, end - i) + 1e-10)).toFixed(2)); }
  return out;
}

function tempo(x, sr = SR) {
  const hop = Math.round(sr / 100), env = [];
  for (let i = 0; i + hop <= x.length; i += hop) { let s = 0; for (let k = i; k < i + hop; k++) s += x[k] * x[k]; env.push(Math.log(s + 1e-9)); }
  const on = env.map((v, i) => Math.max(0, v - (env[i - 1] ?? v)));
  const mean = on.reduce((a, b) => a + b, 0) / on.length; const o = on.map((v) => v - mean);
  let best = 0, bestLag = 50;
  for (let lag = Math.round(6000 / 180); lag <= Math.round(6000 / 70); lag++) {
    let s = 0; for (let i = lag; i < o.length; i++) s += o[i] * o[i - lag];
    const bpm = 6000 / lag, w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115), 2) / 0.35); // gentle preference for common pop tempi
    if (s * w > best) { best = s * w; bestLag = lag; }
  }
  return Math.round(6000 / bestLag);
}

function technical(x, loud) {
  let clips = 0, peak = 0, sq = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a >= 0.999) clips++; if (a > peak) peak = a; sq += x[i] * x[i]; }
  const rms = Math.sqrt(sq / x.length), crest = 20 * Math.log10(peak / (rms + 1e-9));
  const clamp = (v) => Math.max(0, Math.min(5, +v.toFixed(2)));
  const t = {
    loudness: clamp(5 - Math.abs(loud.lufs + 14) * 0.8),
    peaks: clamp(loud.tp <= -1 ? 5 : 5 - (loud.tp + 1) * 2.5),
    clipping: clamp(clips / x.length < 1e-5 ? 5 : 5 - Math.log10(clips / x.length * 1e5) * 2),
    dynamics: clamp(loud.lra >= 4 && loud.lra <= 12 ? 5 : 5 - Math.abs(loud.lra - (loud.lra < 4 ? 4 : 12)) * 0.6),
    crest: clamp(crest >= 8 ? 5 : 5 - (8 - crest) * 0.8),
  };
  const why = {
    loudness: `${loud.lufs.toFixed(1)} LUFS integrated (streaming target ≈ −14)`,
    peaks: `true peak ${loud.tp.toFixed(1)} dBTP (aim ≤ −1.0)`,
    clipping: clips ? `${clips} clipped samples` : 'no clipped samples',
    dynamics: `loudness range ${loud.lra.toFixed(1)} LU`,
    crest: `peak-to-average ${crest.toFixed(1)} dB (below 8 dB sounds squashed)`,
  };
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  return { technical: t, technical_why: why, technical_total: +(total / 25 * 45).toFixed(1) };
}

// Best sections. With timed lyrics, prefer windows that start where the most repeated line (usually the chorus) is sung.
function hooks(energy, duration, lines = []) {
  const n = energy.length; const lo = [...energy].sort((a, b) => a - b)[Math.floor(n * 0.05)] ?? -60, hi = Math.max(...energy, lo + 1);
  const e = energy.map((v) => Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
  const key = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').trim();
  const count = {}; for (const l of lines) { const k = key(l.text); if (k) count[k] = (count[k] || 0) + 1; }
  const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  // walk back from each sung repeat of the top line to the first line of that repeated block (the start of the chorus)
  const chorusStarts = [];
  if (top && top[1] > 1) lines.forEach((l, i) => {
    if (key(l.text) !== top[0]) return;
    let j = i; while (j > 0 && (count[key(lines[j - 1].text)] || 0) > 1 && l.start - lines[j - 1].start < 20 && lines[j].start - lines[j - 1].end < 4) j--;
    chorusStarts.push(lines[j].start);
  });
  const lineStarts = lines.map((l) => l.start);
  const pick = (len) => {
    const cands = new Set();
    for (let s = Math.min(12, Math.max(0, duration - len)); s + len <= duration; s += 1) cands.add(s);
    for (const s of [...chorusStarts, ...lineStarts]) if (s - 0.4 >= 0 && s - 0.4 + len <= duration) cands.add(+(s - 0.4).toFixed(2));
    let best = null;
    for (const s of cands) {
      let sum = 0, c = 0; for (let i = Math.floor(s); i < Math.min(n, Math.floor(s + len)); i++) { sum += e[i]; c++; }
      let score = c ? sum / c : 0;
      if (chorusStarts.some((t) => Math.abs(t - 0.4 - s) < 0.05)) score += 0.15;
      else if (lineStarts.some((t) => Math.abs(t - 0.4 - s) < 0.05)) score += 0.04;
      if (!best || score > best.score) best = { start: +(+s).toFixed(2), end: +(+s + len).toFixed(2), score: +score.toFixed(3) };
    }
    if (!best) best = { start: 0, end: Math.min(len, duration), score: 0 };
    const first = lines.find((l) => l.start >= best.start - 0.1 && l.start < best.end);
    best.first_line = first ? first.text : '';
    return best;
  };
  return { '30s': pick(30), '15s': pick(15) };
}

module.exports = { decode, energy1s, tempo, technical, hooks, SR };
