// MusicPilot AI — on-device audio analysis (no internet, no cost) + lossless WAV export.
(function () {
  const toURL = p => 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');

  async function decode(path, sampleRate) {
    const buf = await (await fetch(toURL(path))).arrayBuffer();
    const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 44100, sampleRate || 44100);
    return await ctx.decodeAudioData(buf);
  }

  async function kWeighted(ab) {
    const oc = new OfflineAudioContext(ab.numberOfChannels, ab.length, ab.sampleRate);
    const src = oc.createBufferSource(); src.buffer = ab;
    const shelf = oc.createBiquadFilter(); shelf.type = 'highshelf'; shelf.frequency.value = 1681; shelf.gain.value = 4;
    const hp = oc.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = 0.5;
    src.connect(shelf); shelf.connect(hp); hp.connect(oc.destination); src.start();
    return await oc.startRendering();
  }

  function integrated(kb) {   // ITU-R BS.1770 gated loudness (approximation of the K-filter via biquads)
    const sr = kb.sampleRate, block = Math.round(sr * 0.4), hop = Math.round(sr * 0.1);
    const ch = [...Array(kb.numberOfChannels)].map((_, i) => kb.getChannelData(i));
    const z = [];
    for (let s = 0; s + block <= kb.length; s += hop) {
      let sum = 0; for (const c of ch) { let e = 0; for (let i = s; i < s + block; i += 2) e += c[i] * c[i]; sum += e / (block / 2); }
      z.push(sum);
    }
    const L = x => -0.691 + 10 * Math.log10(x + 1e-12);
    let g = z.filter(x => L(x) > -70); if (!g.length) return { lufs: -70, st: [] };
    const rel = L(g.reduce((a, b) => a + b, 0) / g.length) - 10; g = g.filter(x => L(x) > rel);
    // short-term (3 s) values for consistency
    const st = []; for (let k = 0; k + 30 <= z.length; k += 10) st.push(L(z.slice(k, k + 30).reduce((a, b) => a + b, 0) / 30));
    return { lufs: L(g.reduce((a, b) => a + b, 0) / g.length), st };
  }

  async function analyse(path, onStep = () => { }) {
    onStep('Decoding audio'); const ab = await decode(path);
    const L = ab.getChannelData(0), R = ab.numberOfChannels > 1 ? ab.getChannelData(1) : L;
    onStep('Measuring peaks and clipping');
    let peak = 0, clips = 0, run = 0, sxy = 0, sxx = 0, syy = 0, sq = 0;
    for (let i = 0; i < L.length; i++) {
      const a = Math.abs(L[i]), b = Math.abs(R[i]); const m = Math.max(a, b); if (m > peak) peak = m;
      if (m >= 0.995) { run++; if (run === 3) clips++; } else run = 0;
      if ((i & 7) === 0) { sxy += L[i] * R[i]; sxx += L[i] * L[i]; syy += R[i] * R[i]; }
      sq += (L[i] * L[i] + R[i] * R[i]) / 2;
    }
    const rms = Math.sqrt(sq / L.length);
    onStep('Measuring loudness (BS.1770)'); const kb = await kWeighted(ab); const { lufs, st } = integrated(kb);
    const body = st.slice(Math.floor(st.length * .1), Math.floor(st.length * .9)); const mean = body.reduce((a, b) => a + b, 0) / Math.max(1, body.length);
    const sd = Math.sqrt(body.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, body.length));
    const sorted = [...st].sort((a, b) => a - b); const lra = sorted.length ? sorted[Math.floor(sorted.length * .95)] - sorted[Math.floor(sorted.length * .1)] : 0;
    const tail = L.subarray(L.length - Math.round(ab.sampleRate * .15)); let te = 0; for (const x of tail) te += x * x;
    const endDb = 10 * Math.log10(te / tail.length + 1e-12);
    const res = {
      duration: ab.duration, sample_rate: ab.sampleRate, peak_db: 20 * Math.log10(peak + 1e-9), lufs, lra, loudness_std: sd, clip_events: clips,
      lr_correlation: sxy / Math.sqrt(sxx * syy + 1e-12), crest_db: 20 * Math.log10(peak / (rms + 1e-9)), end_db: endDb,
    };
    res.technical = score(res); return res;
  }

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function score(a) {   // same rubric as the full pipeline (subset that can be measured on-device)
    const s = {}, why = {};
    const d = Math.abs(a.lufs + 14); s.loudness = clamp(5 - 2.5 * Math.max(0, d - .7), 0, 5); why.loudness = `${a.lufs.toFixed(1)} LUFS (target ≈ −14)`;
    s.peaks = a.peak_db <= -1 ? 5 : a.peak_db <= -0.1 ? 3 : 1; why.peaks = `sample peak ${a.peak_db.toFixed(1)} dBFS`;
    s.clipping = a.clip_events === 0 ? 5 : clamp(5 - a.clip_events / 20, 0, 5); why.clipping = `${a.clip_events} clip events`;
    s.dynamics = a.lra >= 4.5 && a.lra <= 9 ? 5 : (a.lra >= 3.5 && a.lra <= 11 ? 3.5 : 2); why.dynamics = `loudness range ≈ ${a.lra.toFixed(1)} LU`;
    s.stereo = a.lr_correlation >= .6 ? 5 : a.lr_correlation >= .4 ? 3.5 : 2; why.stereo = `L/R correlation ${a.lr_correlation.toFixed(2)}`;
    s.ending = a.end_db > -25 ? 1 : a.end_db > -45 ? 3 : 5; why.ending = a.end_db > -25 ? 'file ends at full level — sounds cut off' : a.end_db > -45 ? 'tail clipped short' : 'ends cleanly';
    return { s, why, total: Object.values(s).reduce((x, y) => x + y, 0), max: 30 };
  }

  async function exportWav(srcPath, destPath) {   // lossless: FLAC/WAV -> 16-bit PCM WAV at the source sample rate
    const probe = await decode(srcPath); const sr = probe.sampleRate;
    const ab = sr === 44100 ? probe : await decode(srcPath, sr);
    const n = ab.length, chs = ab.numberOfChannels, out = new DataView(new ArrayBuffer(44 + n * chs * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); out.setUint32(4, 36 + n * chs * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true);
    out.setUint16(22, chs, true); out.setUint32(24, sr, true); out.setUint32(28, sr * chs * 2, true); out.setUint16(32, chs * 2, true); out.setUint16(34, 16, true);
    w(36, 'data'); out.setUint32(40, n * chs * 2, true);
    const data = [...Array(chs)].map((_, c) => ab.getChannelData(c)); let o = 44;
    for (let i = 0; i < n; i++) for (let c = 0; c < chs; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, Math.round(v * 32768) > 32767 ? 32767 : Math.round(v * 32768), true); o += 2; }
    return await window.mp.writeBinary(destPath, new Uint8Array(out.buffer));
  }

  window.MPAudio = { analyse, exportWav, toURL };
})();
