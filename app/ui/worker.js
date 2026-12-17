// MusicPilot hidden worker: runs jobs for the main process.
//  transcribe: speech recognition on this PC (Whisper, open model, free) -> word timestamps for lyric timing
//  render:     draws every video frame with the same LyricRenderer as the Video Studio and streams them to ffmpeg
//  art:        cover, thumbnail and promo images
const W = window.worker;
const fileURL = (p) => 'file:///' + String(p).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');

let asr = null, asrKey = '';
async function getASR(modelRoot, model) {
  const key = modelRoot + '|' + model; if (asr && asrKey === key) return asr;
  const T = await import('./vendor/transformers.min.js');
  T.env.allowRemoteModels = false; T.env.allowLocalModels = true; T.env.useBrowserCache = false;
  T.env.localModelPath = fileURL(modelRoot) + '/';
  T.env.backends.onnx.wasm.wasmPaths = new URL('./vendor/', location.href).href;
  T.env.backends.onnx.wasm.numThreads = 1;
  asr = await T.pipeline('automatic-speech-recognition', model, { dtype: 'q8', device: 'wasm' }); asrKey = key;
  return asr;
}

async function transcribe(job) {
  const buf = await (await fetch(fileURL(job.pcm))).arrayBuffer();
  const audio = new Float32Array(buf); const SR = 16000, dur = audio.length / SR;
  const recog = await getASR(job.modelRoot, job.model);
  // our own 24 s windows, 6 s overlap: steadier than one long pass on sung vocals over a band
  const WIN = 24, STEP = 18, words = [];
  const opts = { return_timestamps: 'word', task: 'transcribe', max_new_tokens: 160 };
  if (job.language) opts.language = job.language;
  for (let st = 0; st < dur; st += STEP) {
    const seg = audio.subarray(Math.floor(st * SR), Math.min(audio.length, Math.floor((st + WIN) * SR))); if (seg.length < SR) break;
    let r; try { r = await recog(seg, opts); } catch (e) { r = { chunks: [] }; }
    const lo = st === 0 ? 0 : st + (WIN - STEP) / 2, hi = st + STEP >= dur - 0.01 ? 1e9 : st + WIN - (WIN - STEP) / 2;
    for (const c of r.chunks || []) {
      const s = c.timestamp[0] + st, e = (c.timestamp[1] ?? c.timestamp[0] + 0.3) + st;
      if (s >= lo && s < hi) words.push({ text: c.text, timestamp: [+s.toFixed(2), +e.toFixed(2)] });
    }
    W.progress(job.id, Math.min(1, (st + STEP) / dur));
  }
  return { chunks: words };
}

const cv = document.getElementById('cv');
async function fontsFor(th) {
  const fams = [`40px "${th.font}"`, `600 40px "${th.font}"`, `500 40px "${th.font2 || th.font}"`, `600 40px "${th.font2 || th.font}"`, '600 40px Montserrat'];
  await Promise.all(fams.map((f) => document.fonts.load(f))).catch(() => { });
}
const jpeg = (c, q = 0.9) => new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', q));

async function render(job) {
  const o = job.opts; await fontsFor(o.theme);
  cv.width = o.W; cv.height = o.H;
  const rend = new window.LyricRenderer(cv, o);
  // raw pixels straight to ffmpeg: reading pixels is ~100x faster than JPEG-encoding each frame in the browser
  const ctx = cv.getContext('2d', { willReadFrequently: true }); const n = Math.ceil(o.dur * o.fps); let batch = [];
  for (let i = 0; i < n; i++) {
    rend.draw(o.start + i / o.fps);
    batch.push(ctx.getImageData(0, 0, o.W, o.H).data);
    if (batch.length === 2 || i === n - 1) { const more = await W.frames(job.stream, batch); batch = []; if (i % 30 < 2) W.progress(job.id, (i + 1) / n); if (more === false) break; }
  }
  return { frames: n };
}

function fitText(ctx, text, font, maxW, size) { let s = size; do { ctx.font = font.replace('{s}', s); if (ctx.measureText(text).width <= maxW) break; s -= 2; } while (s > 12); return s; }
function wrap(ctx, text, maxW) { const out = []; let cur = ''; for (const w of text.split(/\s+/)) { const t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { out.push(cur); cur = w; } else cur = t; } if (cur) out.push(cur); return out; }

async function art(job) {
  const th = job.theme; await fontsFor(th); const out = [];
  for (const a of job.items) {
    cv.width = a.W; cv.height = a.H; const ctx = cv.getContext('2d');
    const rend = new window.LyricRenderer(cv, { id: job.songId, theme: th, lines: [], title: '', artist: '', mode: 'full', start: 0, dur: 999, energy: [], tempo: 100 });
    rend.background(a.t || 9.5, 0.7, 0.2);
    const W = a.W, H = a.H, base = Math.min(W, H); const title = job.title, artist = (job.artist || '').toUpperCase().split('').join(' ');
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const g = ctx.createLinearGradient(0, H * 0.55, 0, H); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.55)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const wide = W / H > 1.3;
    let size = Math.round(base * (wide ? 0.16 : 0.115));
    ctx.font = `${size}px "${th.font}"`; let lines = wrap(ctx, title, W * 0.86);
    if (lines.length > 2) { size = Math.round(size * 0.78); ctx.font = `${size}px "${th.font}"`; lines = wrap(ctx, title, W * 0.86); }
    size = Math.min(...lines.map((l) => fitText(ctx, l, `{s}px "${th.font}"`, W * 0.9, size))); ctx.font = `${size}px "${th.font}"`;
    const artistY = H * (wide ? 0.86 : 0.92), lh = size * 1.08, y0 = artistY - base * 0.075 - (lines.length - 1) * lh;
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = base * 0.02; ctx.fillStyle = '#fff';
    lines.forEach((l, k) => ctx.fillText(l, W / 2, y0 + k * lh));
    ctx.shadowBlur = base * 0.01; ctx.fillStyle = th.accent || '#fff'; ctx.font = `600 ${Math.round(base * 0.032)}px "${th.font2 || 'Montserrat'}"`; ctx.fillText(artist, W / 2, artistY);
    ctx.shadowBlur = 0;
    out.push({ name: a.name, bytes: await jpeg(cv, 0.93) });
  }
  return { images: out };
}

W.onJob(async (job) => {
  try {
    const fn = { transcribe, render, art }[job.type]; if (!fn) throw new Error('unknown job ' + job.type);
    W.done(job.id, await fn(job));
  } catch (e) { W.done(job.id, null, String(e && e.stack || e).slice(0, 800)); }
});
W.ready();
