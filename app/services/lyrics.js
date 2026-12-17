// Timed lyric lines from speech-recognition word timestamps.
//  - song file has lyrics embedded (Suno does this): your own lines, timed by aligning them to the recognised words
//  - no lyrics: the recognised words split into lines, marked "transcribed" so you know to proof-read them
// Pure functions (no Electron), so they are unit-tested on their own.

const norm = (w) => String(w || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}']/gu, '');

function isHeader(line) {
  const s = line.trim();
  if (!s) return true;
  if (/^\[.*\]$/.test(s) || /^\(.*\)$/.test(s) && /intro|outro|verse|chorus|bridge|instrumental|solo|hook|break/i.test(s)) return true;
  if (/^[A-Z0-9 \-:]+$/.test(s) && s.split(/\s+/).length <= 3 && !/[a-z]/.test(s)) return true;
  return false;
}
const sectionOf = (line) => line.trim().replace(/^[\[(]|[\])]$/g, '').replace(/:$/, '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// similarity of two short strings (0..1), Ratcliff-Obershelp style like Python's difflib
function ratio(a, b) {
  const m = (x, y) => {
    if (!x.length || !y.length) return 0;
    let best = 0, bi = 0, bj = 0;
    for (let i = 0; i < x.length; i++) for (let j = 0; j < y.length; j++) { let k = 0; while (i + k < x.length && j + k < y.length && x[i + k] === y[j + k]) k++; if (k > best) { best = k; bi = i; bj = j; } }
    if (!best) return 0;
    return best + m(x.slice(0, bi), y.slice(0, bj)) + m(x.slice(bi + best), y.slice(bj + best));
  };
  return 2 * m(a, b) / (a.length + b.length);
}
function sim(a, b) {
  if (a === b) return 2;
  if (a.length > 2 && b.length > 2 && ratio(a, b) >= 0.75) return 1;
  return -1;
}

// Monotonic global alignment (Needleman-Wunsch); skipping recognised words is cheap (ad-libs, intros).
function align(A, B, gap = -0.6) {
  const n = A.length, m = B.length, W = m + 1;
  const D = new Float32Array((n + 1) * W), T = new Int8Array((n + 1) * W);
  for (let i = 1; i <= n; i++) { D[i * W] = i * gap; T[i * W] = 1; }
  for (let j = 1; j <= m; j++) T[j] = 2;
  for (let i = 1; i <= n; i++) {
    const a = A[i - 1];
    for (let j = 1; j <= m; j++) {
      const d = D[(i - 1) * W + j - 1] + sim(a, B[j - 1]), u = D[(i - 1) * W + j] + gap, l = D[i * W + j - 1] + gap * 0.5;
      if (d >= u && d >= l) { D[i * W + j] = d; T[i * W + j] = 0; } else if (u >= l) { D[i * W + j] = u; T[i * W + j] = 1; } else { D[i * W + j] = l; T[i * W + j] = 2; }
    }
  }
  let j = 0; for (let k = 1; k <= m; k++) if (D[n * W + k] > D[n * W + j]) j = k;
  let i = n; const out = new Map();
  while (i > 0 && j > 0) {
    const t = T[i * W + j];
    if (t === 0) { if (sim(A[i - 1], B[j - 1]) > 0) out.set(i - 1, j - 1); i--; j--; } else if (t === 1) i--; else j--;
  }
  return out;
}

// chunks: [{ text, timestamp: [start, end] }] as returned by the speech recogniser with word timestamps
function wordsFrom(chunks) {
  const out = [];
  for (const c of chunks || []) {
    const [s, e] = c.timestamp || []; if (s == null) continue;
    let ws = s, we = e == null ? s + 0.4 : e;
    if (we - ws > 1.2) ws = we - 0.6;   // recognisers stretch a word back over the silence before it: trust the end time
    for (const piece of String(c.text).trim().split(/\s+/)) { const n = norm(piece); if (n) out.push({ n, raw: piece, s: ws, e: we }); }
  }
  return dropLoops(out);
}
// speech recognisers sometimes repeat a phrase over and over during instrumentals: drop runs of the same 1-4 word pattern
function dropLoops(ws) {
  const out = [];
  for (let i = 0; i < ws.length; i++) {
    let looped = false;
    for (let L = 1; L <= 4 && !looped; L++) {
      if (out.length < L * 3) continue;
      let same = true;
      for (let r = 1; r <= 2 && same; r++) for (let k = 0; k < L; k++) if (out[out.length - L * r + k]?.n !== out[out.length - L * (r + 1) + k]?.n) { same = false; break; }
      if (same && ws[i].n === out[out.length - L].n) looped = true;
    }
    if (!looped) out.push(ws[i]);
  }
  return out;
}

function finish(lines) {
  const n = lines.length;
  for (let i = 0; i < n; i++) {
    const l = lines[i], nxt = i + 1 < n ? lines[i + 1].start : l.end + 3;
    l.show_until = Math.min(Math.max(l.end + 0.3, l.end), nxt - 0.05, l.end + 2.5);
    if (l.show_until - l.start < 1.0) l.show_until = l.start + 1.0;
    l.start = +l.start.toFixed(2); l.end = +l.end.toFixed(2); l.show_until = +l.show_until.toFixed(2);
  }
  return lines;
}

function alignKnown(lyricsText, chunks) {
  const lines = []; let sec = 'Intro';
  for (const raw of String(lyricsText).split(/\r?\n/)) {
    if (isHeader(raw)) { if (raw.trim()) sec = sectionOf(raw); continue; }
    const text = raw.trim(); lines.push({ text, section: sec, toks: text.split(/\s+/).map(norm).filter(Boolean) });
  }
  const W = wordsFrom(chunks);
  const L = []; lines.forEach((l, i) => l.toks.forEach((k) => L.push(k)));
  const match = align(L, W.map((w) => w.n));
  let pos = 0;
  for (const l of lines) {
    const idx = []; for (let j = pos; j < pos + l.toks.length; j++) if (match.has(j)) idx.push(match.get(j));
    l.matched = +(idx.length / Math.max(1, l.toks.length)).toFixed(2);
    if (idx.length) {
      l.start = W[Math.min(...idx)].s; l.end = W[Math.max(...idx)].e; l.words = [];
      for (let j = pos; j < pos + l.toks.length; j++) if (match.has(j)) l.words.push({ t: l.toks[j - pos], s: W[match.get(j)].s, e: W[match.get(j)].e });
    }
    pos += l.toks.length;
  }
  // lines with no matched words: share out the gap between their neighbours
  const n = lines.length;
  for (let i = 0; i < n; i++) {
    if (lines[i].start != null) continue;
    let a = i; while (a > 0 && lines[a - 1].start == null) a--;
    let b = i; while (b + 1 < n && lines[b + 1].start == null) b++;
    const gs = a > 0 ? lines[a - 1].end : 0, ge = b + 1 < n ? lines[b + 1].start : gs + 4 * (b - a + 1);
    const span = Math.max(0.5, (ge - gs) / (b - a + 1));
    for (let k = a; k <= b; k++) { lines[k].start = gs + (k - a) * span; lines[k].end = gs + (k - a + 1) * span - 0.1; lines[k].interpolated = true; }
  }
  for (const l of lines) { delete l.toks; l.display = !(l.interpolated && l.end - l.start < 0.8); }
  const cov = lines.length ? lines.reduce((s, l) => s + l.matched, 0) / lines.length : 0;
  return { source: 'artist', coverage: +cov.toFixed(2), lines: finish(lines) };
}

function fromTranscript(chunks) {
  const ws = wordsFrom(chunks); const lines = []; let cur = [];
  const flush = () => { if (!cur.length) return; lines.push({ text: cur.map((w) => w.raw).join(' ').replace(/^\W+/, ''), section: '', start: cur[0].s, end: cur[cur.length - 1].e, words: cur.map((w) => ({ t: w.n, s: w.s, e: w.e })) }); cur = []; };
  for (let k = 0; k < ws.length; k++) {
    const w = ws[k]; cur.push(w);
    const gap = k + 1 < ws.length ? ws[k + 1].s - w.e : 9;
    const capNext = k + 1 < ws.length && /^[A-Z]/.test(ws[k + 1].raw) && !/^(I|I'm|I'll|I've|I'd)$/.test(ws[k + 1].raw);
    if (cur.length >= 8 || gap > 0.6 || (cur.length >= 4 && (/[,.!?]$/.test(w.raw) || capNext))) flush();
  }
  flush();
  return { source: 'transcribed', coverage: 0, lines: finish(lines.filter((l) => l.words.length >= 2 || l.end - l.start > 0.6)) };
}

// Fallback when no speech recogniser is available: spread embedded lyric lines over the loud parts of the song.
function spreadKnown(lyricsText, energy, duration) {
  const res = alignKnown(lyricsText, []);
  const e = energy || []; const thr = e.length ? [...e].sort((a, b) => a - b)[Math.floor(e.length * 0.3)] : 0;
  const active = []; for (let i = 0; i < e.length; i++) if (e[i] >= thr) active.push(i);
  const startAt = active.length ? Math.max(active[0], 4) : 8, endAt = active.length ? active[active.length - 1] : (duration || 180) - 8;
  const span = (endAt - startAt) / Math.max(1, res.lines.length);
  res.lines.forEach((l, k) => { l.start = startAt + k * span; l.end = l.start + span * 0.85; l.words = []; l.interpolated = true; l.display = true; });
  res.source = 'artist-untimed'; res.coverage = 0; res.lines = finish(res.lines);
  return res;
}

module.exports = { norm, isHeader, alignKnown, fromTranscript, spreadKnown, wordsFrom, align };
