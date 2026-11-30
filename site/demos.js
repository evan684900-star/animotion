// Animotion — démos jouables : pixel art (symétrie, mode tuile), animation image par image, transitions
(() => {
  const $ = (s) => document.querySelector(s);
  const N = 16;
  const PAL = ['#1d2b53', '#7e2553', '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#fff1e8'];

  // ---------- onglets ----------
  for (const b of document.querySelectorAll('.tab')) b.onclick = () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.demo').forEach((d) => d.classList.toggle('on', d.dataset.demo === b.dataset.tab));
    if (b.dataset.tab === 'trans') Tr.kick();
  };

  // ---------- outils communs : grille de pixels ----------
  const blank = () => new Array(N * N).fill(null);
  function paint(ctx, px, alpha = 1) {
    ctx.globalAlpha = alpha;
    for (let i = 0; i < N * N; i++) if (px[i]) { ctx.fillStyle = px[i]; ctx.fillRect(i % N, (i / N) | 0, 1, 1); }
    ctx.globalAlpha = 1;
  }
  function line(x0, y0, x1, y1, fn) {
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) { fn(x0, y0); if (x0 === x1 && y0 === y1) break; const e2 = 2 * err; if (e2 >= dy) { err += dy; x0 += sx; } if (e2 <= dx) { err += dx; y0 += sy; } }
  }
  /** Dessin au pointeur sur un canvas N×N ; plot(x, y, effacer) */
  function drawable(cv, plot, done) {
    let last = null, erase = false;
    const at = (e) => { const r = cv.getBoundingClientRect(); return [Math.floor(((e.clientX - r.left) / r.width) * N), Math.floor(((e.clientY - r.top) / r.height) * N)]; };
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); erase = e.button === 2; last = at(e); plot(...last, erase); done(); });
    cv.addEventListener('pointermove', (e) => { if (!last) return; const p = at(e); line(last[0], last[1], p[0], p[1], (x, y) => plot(x, y, erase)); last = p; done(); });
    const up = () => (last = null);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
  }
  function palette(el, get, set) {
    el.innerHTML = '';
    for (const c of PAL) {
      const b = document.createElement('button');
      b.style.background = c;
      b.title = c;
      b.className = c === get() ? 'on' : '';
      b.onclick = () => { set(c); palette(el, get, set); };
      el.appendChild(b);
    }
  }
  // petit slime de départ
  const SLIME = ['................', '................', '................', '................', '.....######.....', '....#666666#....', '...#66966666#...', '..#6699666666#..', '..#6666666666#..', '..#66#6666#66#..', '..#6666666666#..', '..#6666666666#..', '...#66666666#...', '....########....', '................', '................'];
  const fromArt = (art, map) => { const p = blank(); art.forEach((row, y) => [...row].forEach((ch, x) => { if (map[ch]) p[y * N + x] = map[ch]; })); return p; };

  // ---------- 1. pixel art : symétrie + mode tuile ----------
  {
    const cv = $('#pxCanvas'), ctx = cv.getContext('2d'), tcv = $('#pxTile'), tctx = tcv.getContext('2d'), stage = cv.parentElement;
    tcv.width = tcv.height = N * 3;
    let px = fromArt(SLIME, { '#': '#1d2b53', 6: '#00e436', 9: '#fff1e8' }), color = '#29adff', sym = false, tile = false;
    const render = () => {
      ctx.clearRect(0, 0, N, N);
      paint(ctx, px);
      if (tile) { tctx.clearRect(0, 0, N * 3, N * 3); for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) { tctx.save(); tctx.translate(i * N, j * N); paint(tctx, px); tctx.restore(); } }
    };
    const set = (x, y, erase) => {
      if (tile) { x = (x + N) % N; y = (y + N) % N; }
      if (x < 0 || y < 0 || x >= N || y >= N) return;
      px[y * N + x] = erase ? null : color;
      if (sym) px[y * N + (N - 1 - x)] = erase ? null : color;
    };
    drawable(cv, set, render);
    palette($('#pxPal'), () => color, (c) => (color = c));
    $('#pxSym').onclick = (e) => { sym = !sym; e.currentTarget.classList.toggle('on', sym); };
    $('#pxTileBtn').onclick = (e) => { tile = !tile; e.currentTarget.classList.toggle('on', tile); stage.classList.toggle('tiled', tile); render(); };
    $('#pxClear').onclick = () => { px = blank(); render(); };
    render();
  }

  // ---------- 2. animation : 4 images, pelure d'oignon, lecture ----------
  {
    const cv = $('#flipCanvas'), ctx = cv.getContext('2d');
    // balle qui rebondit, déjà dessinée : on peut la modifier
    const ball = (cy, sq) => { const p = blank(); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const dx = (x - 7.5) / (3.2 * (sq ? 1.3 : 1)), dy = (y - cy) / (3.2 * (sq ? 0.7 : 1)); if (dx * dx + dy * dy <= 1) p[y * N + x] = dx < -0.3 && dy < -0.3 ? '#fff1e8' : '#ff004d'; } for (let x = 2; x < 14; x++) p[15 * N + x] = '#83769c'; return p; };
    const frames = [ball(3.5), ball(7.5), ball(11.8, true), ball(7.5)];
    let cur = 0, onion = false, playing = false, timer = null, fps = 6;
    const thumbs = $('#flipFrames');
    const render = () => {
      ctx.clearRect(0, 0, N, N);
      if (onion && !playing) { const prev = frames[(cur + frames.length - 1) % frames.length]; ctx.save(); paint(ctx, prev, 0.3); ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = 'rgba(255,79,154,.6)'; ctx.fillRect(0, 0, N, N); ctx.restore(); }
      paint(ctx, frames[cur]);
      thumbs.querySelectorAll('canvas').forEach((t, i) => { const c = t.getContext('2d'); c.clearRect(0, 0, N, N); paint(c, frames[i]); t.parentElement.classList.toggle('on', i === cur); });
    };
    frames.forEach((_, i) => { const b = document.createElement('button'), t = document.createElement('canvas'); t.width = t.height = N; b.appendChild(t); b.onclick = () => { stop(); cur = i; render(); }; thumbs.appendChild(b); });
    drawable(cv, (x, y, erase) => { if (playing) stop(); if (x < 0 || y < 0 || x >= N || y >= N) return; frames[cur][y * N + x] = erase ? null : '#29adff'; }, render);
    const label = () => { $('#flipPlay span').textContent = t(playing ? 'flip.stop' : 'flip.play'); };
    function stop() { playing = false; clearInterval(timer); $('#flipPlay').classList.remove('on'); label(); }
    function play() { playing = true; $('#flipPlay').classList.add('on'); label(); clearInterval(timer); timer = setInterval(() => { cur = (cur + 1) % frames.length; render(); }, 1000 / fps); }
    $('#flipPlay').onclick = () => (playing ? stop() : play());
    $('#flipOnion').onclick = (e) => { onion = !onion; e.currentTarget.classList.toggle('on', onion); render(); };
    $('#flipFps').oninput = (e) => { fps = +e.target.value; $('#flipFpsV').textContent = fps; if (playing) play(); };
    document.addEventListener('langchange', label);
    render();
    // la balle rebondit toute seule quand on arrive sur l'onglet
    document.querySelector('[data-tab="flip"]').addEventListener('click', () => { if (!playing) play(); }, { once: true });
  }

  // ---------- 3. transitions ----------
  const Tr = (() => {
    const cv = $('#trCanvas'), ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
    const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
    // deux scènes dessinées en code : coucher de soleil et nuit étoilée
    const A = mk(), B = mk();
    {
      const a = A.getContext('2d'), g = a.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#2a1450'); g.addColorStop(0.6, '#f0644a'); g.addColorStop(1, '#ffb45a'); a.fillStyle = g; a.fillRect(0, 0, W, H);
      a.fillStyle = '#ffe08a'; a.beginPath(); a.arc(W / 2, H * 0.66, 70, 0, 7); a.fill();
      for (const [col, base, amp, f] of [['#5a2a6a', 250, 50, 90], ['#3a1848', 290, 40, 70], ['#1c0b26', 330, 25, 50]]) { a.fillStyle = col; a.beginPath(); a.moveTo(0, H); for (let x = 0; x <= W; x += 10) a.lineTo(x, base - amp * Math.abs(Math.sin(x / f))); a.lineTo(W, H); a.fill(); }
      const b = B.getContext('2d'), g2 = b.createLinearGradient(0, 0, 0, H);
      g2.addColorStop(0, '#03061a'); g2.addColorStop(1, '#1a2a70'); b.fillStyle = g2; b.fillRect(0, 0, W, H);
      let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      b.fillStyle = '#fff'; for (let i = 0; i < 160; i++) b.fillRect(r() * W, r() * H * 0.75, r() < 0.2 ? 3 : 2, r() < 0.2 ? 3 : 2);
      b.fillStyle = '#f0f0dc'; b.beginPath(); b.arc(W * 0.78, 80, 40, 0, 7); b.fill(); b.fillStyle = '#03061a'; b.beginPath(); b.arc(W * 0.78 + 16, 70, 38, 0, 7); b.fill();
      b.fillStyle = '#0a0e20'; b.beginPath(); b.moveTo(0, H); for (let x = 0; x <= W; x += 10) b.lineTo(x, 300 - 30 * Math.sin(x / 120)); b.lineTo(W, H); b.fill();
    }
    const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
    const TR = {
      fade: (from, to, p) => { ctx.drawImage(from, 0, 0); ctx.globalAlpha = p; ctx.drawImage(to, 0, 0); ctx.globalAlpha = 1; },
      wipe: (from, to, p) => { ctx.drawImage(from, 0, 0); const x = W * ease(p); ctx.save(); ctx.beginPath(); ctx.rect(0, 0, x, H); ctx.clip(); ctx.drawImage(to, 0, 0); ctx.restore(); ctx.fillStyle = '#fff'; ctx.fillRect(x - 2, 0, 4, H); },
      circle: (from, to, p) => { ctx.drawImage(from, 0, 0); ctx.save(); ctx.beginPath(); ctx.arc(W / 2, H / 2, Math.hypot(W, H) / 2 * ease(p), 0, 7); ctx.clip(); ctx.drawImage(to, 0, 0); ctx.restore(); },
      pixel: (from, to, p) => { const k = p < 0.5 ? p * 2 : (1 - p) * 2, s = Math.max(1, Math.round(1 + k * 40)), sm = mk(), c = sm.getContext('2d'); c.drawImage(p < 0.5 ? from : to, 0, 0, W / s, H / s); ctx.imageSmoothingEnabled = false; ctx.drawImage(sm, 0, 0, W / s, H / s, 0, 0, W, H); ctx.imageSmoothingEnabled = true; },
      zoom: (from, to, p) => { const e = ease(p); ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(1 + e * 1.5, 1 + e * 1.5); ctx.globalAlpha = 1 - e; ctx.drawImage(from, -W / 2, -H / 2); ctx.restore(); ctx.save(); ctx.translate(W / 2, H / 2); const s = 0.4 + 0.6 * e; ctx.scale(s, s); ctx.globalAlpha = e; ctx.drawImage(to, -W / 2, -H / 2); ctx.restore(); },
      glitch: (from, to, p) => { const src = p < 0.5 ? from : to, k = Math.sin(p * Math.PI); ctx.drawImage(src, 0, 0); for (let i = 0; i < 14 * k; i++) { const y = Math.random() * H, h = 6 + Math.random() * 30, dx = (Math.random() - 0.5) * 80 * k; ctx.drawImage(Math.random() < 0.5 ? from : to, 0, y, W, h, dx, y, W, h); } ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.35 * k; ctx.drawImage(src, 8 * k, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; },
    };
    const list = $('#trList');
    let current = 'fade', showing = A, anim = null;
    function run(id) {
      current = id;
      const from = showing, to = showing === A ? B : A, t0 = performance.now();
      cancelAnimationFrame(anim);
      const step = (now) => {
        const p = Math.min(1, (now - t0) / 1100);
        ctx.clearRect(0, 0, W, H);
        TR[id](from, to, p);
        if (p < 1) anim = requestAnimationFrame(step); else showing = to;
      };
      anim = requestAnimationFrame(step);
      buttons();
    }
    function buttons() {
      list.innerHTML = '';
      for (const id of Object.keys(TR)) { const b = document.createElement('button'); b.textContent = t('tr.' + id); b.className = id === current ? 'on' : ''; b.onclick = () => run(id); list.appendChild(b); }
    }
    document.addEventListener('langchange', buttons);
    ctx.drawImage(A, 0, 0);
    buttons();
    let kicked = false;
    return { kick: () => { if (!kicked) { kicked = true; setTimeout(() => run('circle'), 300); } } };
  })();
})();
