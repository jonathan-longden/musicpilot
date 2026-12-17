// MusicPilot AI — in-app lyric video renderer (canvas). Same visual language as the pre-rendered videos:
// soft bokeh light, theme gradient, optional custom photo with slow camera move, karaoke-timed lyrics.
(function () {
  function hex(h, a = 1) { h = h.replace('#', ''); const n = parseInt(h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }
  function rng(seed) { let s = seed >>> 0 || 1; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
  function hash(str) { let h = 2166136261; for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }

  class LyricRenderer {
    constructor(canvas, o) {
      this.c = canvas; this.ctx = canvas.getContext('2d'); this.o = o;
      this.W = canvas.width; this.H = canvas.height; this.vertical = this.H > this.W;
      const r = rng(hash(o.id || 'x')); const th = o.theme; const n = th.particles || 24;
      this.p = Array.from({ length: n }, () => ({ x: r(), y: r(), s: 0.02 + r() * 0.09, vx: (r() - .5) * .024, vy: (r() - .5) * .024, c: Math.floor(r() * th.lights.length), a: .25 + r() * .65, ph: r() * 6.28 }));
      this.stars = th.motif === 'stars' ? Array.from({ length: 140 }, () => ({ x: r(), y: r() * .8, b: r() })) : [];
      this.lines = (o.lines || []).filter(l => l.display !== false);
      this.fs = Math.round(this.H * (this.vertical ? 0.046 : 0.066));
    }
    energyAt(t) {
      const e = this.o.energy || []; if (!e.length) return .6;
      const i = Math.min(e.length - 1, Math.floor(t)); return e[i];
    }
    background(t, en, beat) {
      const { ctx, W, H } = this; const th = this.o.theme;
      const g = ctx.createLinearGradient(0, 0, 0, H);
      const sh = 0.08 * Math.sin(t * 0.05);
      g.addColorStop(0, th.sky[0]); g.addColorStop(Math.min(.95, Math.max(.05, .5 - sh)), th.sky[1]); g.addColorStop(1, th.sky[2]);
      ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      if (this.o.bgImage) {   // custom photo with slow Ken Burns move
        const img = this.o.bgImage, k = 1.08 + 0.06 * Math.sin(t * 0.03), ar = img.width / img.height;
        let dw = W * k, dh = dw / ar; if (dh < H * k) { dh = H * k; dw = dh * ar; }
        const dx = (W - dw) / 2 + Math.sin(t * 0.02) * W * 0.02, dy = (H - dh) / 2 + Math.cos(t * 0.025) * H * 0.015;
        ctx.globalAlpha = 0.85; ctx.drawImage(img, dx, dy, dw, dh); ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(0, 0, W, H);
      }
      ctx.globalCompositeOperation = 'lighter';
      if (th.glow) {
        const gx = th.glow.x * W + 0.03 * H * Math.sin(t * .03), gy = th.glow.y * H, gr = th.glow.r * H * 2.2;
        const rg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
        rg.addColorStop(0, hex(th.glow.c, .55 + .2 * en)); rg.addColorStop(1, hex(th.glow.c, 0));
        ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
      }
      if (th.motif === 'stars') for (const s of this.stars) { ctx.fillStyle = `rgba(255,255,255,${.25 + .5 * (0.5 + 0.5 * Math.sin(t * 2 + s.b * 30))})`; ctx.fillRect(s.x * W, s.y * H, 2, 2); }
      if (th.motif === 'trails') for (let k = 0; k < 7; k++) {
        const y = (0.55 + 0.06 * k) * H, sp = .25 + .12 * (k % 3), x = ((t * sp + k * .37) % 1.6 - .3) * W;
        const lg = ctx.createLinearGradient(x - W * .35, 0, x, 0); const col = th.lights[k % th.lights.length];
        lg.addColorStop(0, hex(col, 0)); lg.addColorStop(1, hex(col, .55)); ctx.fillStyle = lg; ctx.fillRect(x - W * .35, y - H * .006, W * .35, H * .012);
      }
      if (th.motif === 'waves') {
        for (let k = 0; k < 9; k++) {
          const y = H * (0.66 + k * 0.04), a = 0.05 + 0.04 * en;
          ctx.strokeStyle = hex(th.lights[0], a); ctx.lineWidth = H * 0.004; ctx.beginPath();
          for (let x = 0; x <= W; x += W / 60) ctx.lineTo(x, y + Math.sin(x / W * 12 + t * 1.2 + k) * H * 0.006);
          ctx.stroke();
        }
      }
      for (const p of this.p) {
        const x = ((p.x + p.vx * t) % 1.2 + 1.2) % 1.2 - .1, y = ((p.y + p.vy * t + .02 * Math.sin(t * .4 + p.ph)) % 1.2 + 1.2) % 1.2 - .1;
        const r = p.s * H * (1 + .25 * beat), a = p.a * (.35 + .65 * en) * (.75 + .25 * Math.sin(t * .7 + p.ph)) * .33;
        const rg = ctx.createRadialGradient(x * W, y * H, 0, x * W, y * H, r);
        const col = this.o.theme.lights[p.c];
        rg.addColorStop(0, hex(col, a)); rg.addColorStop(.6, hex(col, a * .8)); rg.addColorStop(1, hex(col, 0));
        ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x * W, y * H, r, 0, 6.29); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      // vignette + lyric scrim
      const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .3, W / 2, H / 2, Math.max(W, H) * .75);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.55)'); ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
      const zy = H * (this.vertical ? .60 : .72), sg = ctx.createLinearGradient(0, zy - H * .18, 0, zy + H * .18);
      sg.addColorStop(0, 'rgba(0,0,0,0)'); sg.addColorStop(.5, 'rgba(0,0,0,0.32)'); sg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sg; ctx.fillRect(0, zy - H * .18, W, H * .36);
    }
    wrap(text, font, maxW) {
      const ctx = this.ctx; ctx.font = font; const words = text.split(/\s+/); const lines = []; let cur = '';
      for (const w of words) { const t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
      if (cur) lines.push(cur); return lines;
    }
    lyric(t) {
      const { ctx, W, H } = this; const th = this.o.theme, fs = this.fs;
      const i = this.lines.findIndex(l => t >= l.start && t < l.show_until);
      if (i < 0) return;
      const l = this.lines[i], age = t - l.start, out = l.show_until - t;
      const alpha = Math.min(1, age / .22, out / .26), sc = .96 + .04 * Math.min(1, age / .26);
      const font = `${th.font === 'Poppins' || th.font === 'Montserrat' ? '600 ' : ''}${fs}px "${th.font}"`;
      const maxW = W * (this.vertical ? .86 : .80); const rows = this.wrap(l.text, font, maxW);
      const y0 = H * (this.vertical ? .60 : .72) - (rows.length - 1) * fs * .6;
      // karaoke progress: fraction of characters sung
      let prog = 1;
      const ws = l.words || [];
      if (ws.length && !l.interpolated) {
        const total = l.text.length; let done = 0; const toks = l.text.split(/\s+/);
        for (let k = 0; k < toks.length; k++) {
          const w = ws[Math.min(ws.length - 1, Math.floor(k * ws.length / toks.length))];
          if (t >= w.e) done += toks[k].length + 1; else if (t > w.s) { done += (toks[k].length + 1) * (t - w.s) / Math.max(.08, w.e - w.s); break; } else break;
        }
        prog = Math.min(1, done / total);
      } else prog = Math.min(1, Math.max(0, (t - l.start) / Math.max(.2, l.end - l.start)));
      ctx.save(); ctx.globalAlpha = alpha; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = font;
      ctx.translate(W / 2, y0); ctx.scale(sc, sc); ctx.translate(-W / 2, -y0);
      let charsLeft = prog * l.text.length;
      rows.forEach((row, k) => {
        const y = y0 + k * fs * 1.2, w = ctx.measureText(row).width, x0 = W / 2 - w / 2;
        ctx.shadowColor = 'rgba(0,0,0,.65)'; ctx.shadowBlur = fs * .35; ctx.shadowOffsetY = fs * .05;
        ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.fillText(row, W / 2, y);
        const frac = Math.max(0, Math.min(1, charsLeft / row.length)); charsLeft -= row.length + 1;
        if (frac > 0) { ctx.save(); ctx.beginPath(); ctx.rect(x0 - 4, y - fs, w * frac + 4, fs * 2); ctx.clip(); ctx.shadowBlur = 0; ctx.fillStyle = th.accent; ctx.fillText(row, W / 2, y); ctx.restore(); }
      });
      ctx.restore();
      const nx = this.lines[i + 1];
      if (nx && nx.start - l.show_until < 1.5) {
        ctx.save(); ctx.globalAlpha = Math.min(.7, alpha * .7); ctx.textAlign = 'center'; ctx.font = `500 ${Math.round(fs * .6)}px "${th.font2 || th.font}"`;
        ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 8;
        ctx.fillText(nx.text, W / 2, y0 + rows.length * fs * 1.2 + fs * .25, W * .9); ctx.restore();
      }
    }
    titles(t) {
      const { ctx, W, H } = this; const o = this.o, th = o.theme, fs = this.fs;
      ctx.save(); ctx.textAlign = 'center'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 14;
      if (o.mode === 'short') {
        const y = H * (this.vertical ? .13 : .09), a = Math.min(1, (t - o.start) / .4);
        ctx.globalAlpha = a; ctx.fillStyle = '#fff'; ctx.font = `600 ${fs * .95 * (this.vertical ? 1 : .7)}px "${th.font2 || th.font}"`; ctx.fillText(o.title, W / 2, y);
        ctx.fillStyle = th.accent; ctx.font = `600 ${fs * .5}px Montserrat`; ctx.fillText(o.artist.toUpperCase().split('').join(' '), W / 2, y + fs * 1.0);
        const by = H * (this.vertical ? .90 : .95), bx0 = W * .12, bw = W * .76, pr = Math.min(1, (t - o.start) / o.dur);
        ctx.shadowBlur = 0; ctx.globalAlpha = .3; ctx.fillStyle = '#fff'; ctx.fillRect(bx0, by, bw, 6);
        ctx.globalAlpha = 1; ctx.fillStyle = th.accent; ctx.fillRect(bx0, by, bw * pr, 6);
      } else {
        const first = this.lines.length ? this.lines[0].start : 6, early = first < 4, end = early ? 6 : Math.min(Math.max(3.5, first - .4), 9);
        const rt = t - o.start; if (rt < end) {
          const a = Math.min(1, rt / .9, (end - rt) / .7); const y = H * (early ? .22 : .45), k = early ? .7 : 1;
          ctx.globalAlpha = Math.max(0, a); ctx.fillStyle = '#fff'; ctx.font = `${fs * 1.9 * k}px "${th.font}"`; ctx.fillText(o.title, W / 2, y);
          ctx.fillStyle = th.accent; ctx.font = `600 ${fs * .7 * k}px Montserrat`; ctx.fillText(o.artist.toUpperCase().split('').join(' '), W / 2, y + fs * 1.7 * k);
        }
      }
      ctx.restore();
    }
    draw(t) {
      const o = this.o, en = this.energyAt(t), period = 60 / (o.tempo || 100), ph = (t % period) / period, beat = Math.exp(-ph * 6) * en;
      this.background(t, en, beat); this.lyric(t); this.titles(t);
      const rt = t - o.start, fade = Math.min(1, rt / 1.2, (o.start + o.dur - t) / (o.mode === 'short' ? .8 : 2.5));
      if (fade < 1) { this.ctx.fillStyle = `rgba(0,0,0,${1 - Math.max(0, fade)})`; this.ctx.fillRect(0, 0, this.W, this.H); }
    }
  }
  window.LyricRenderer = LyricRenderer;
})();
