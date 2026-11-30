// Animotion — site : langue, menu Télécharger, effets au scroll, fond de pixels
(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- langue (FR / EN) ----------
  let lang;
  try { lang = localStorage.getItem('lang'); } catch {}
  if (!lang) lang = (navigator.language || 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en';
  window.t = (k) => (I18N[lang] && I18N[lang][k]) || I18N.fr[k] || k;
  function applyLang() {
    document.documentElement.lang = lang;
    for (const n of $$('[data-i18n]')) n.textContent = t(n.dataset.i18n);
    document.title = t('title');
    document.dispatchEvent(new Event('langchange'));
  }
  $('#lang').onclick = () => {
    lang = lang === 'fr' ? 'en' : 'fr';
    try { localStorage.setItem('lang', lang); } catch {}
    applyLang();
  };
  applyLang();

  // ---------- menu Télécharger (en haut à gauche) ----------
  const dl = $('#dl'), dlBtn = $('.dl-btn', dl);
  const setDl = (open) => { dl.classList.toggle('open', open); dlBtn.setAttribute('aria-expanded', open); };
  dlBtn.onclick = (e) => { e.stopPropagation(); setDl(!dl.classList.contains('open')); };
  document.addEventListener('click', (e) => { if (!dl.contains(e.target)) setDl(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setDl(false); });
  $('.find').onclick = () => { scrollTo({ top: 0, behavior: 'smooth' }); setTimeout(() => setDl(true), 500); };

  // ---------- lueur qui suit la souris ----------
  const glow = $('.glow');
  addEventListener('pointermove', (e) => { glow.style.setProperty('--mx', e.clientX + 'px'); glow.style.setProperty('--my', e.clientY + 'px'); }, { passive: true });

  // ---------- effets liés au scroll ----------
  const hero = $('.hero'), modes = $('#modes'), modeItems = $$('.mode'), modeImgs = $$('.modes-shots img'), bar = $('#modeBar');
  let curMode = 0, ticking = false;
  function onScroll() {
    ticking = false;
    const vh = innerHeight, y = scrollY;
    // accueil : le titre s'efface, la capture se redresse en 3D
    const hp = Math.min(1, Math.max(0, y / (hero.offsetHeight * 0.9)));
    hero.style.setProperty('--hp', reduce ? 0 : hp.toFixed(3));
    // 3 modes : section épinglée, la progression choisit le mode affiché
    const top = modes.offsetTop, h = modes.offsetHeight - vh;
    const mp = Math.min(1, Math.max(0, (y - top) / h));
    bar.style.width = (mp * 100).toFixed(1) + '%';
    const m = Math.min(2, Math.floor(mp * 3 * 0.999));
    if (m !== curMode) {
      curMode = m;
      modeItems.forEach((n, i) => n.classList.toggle('on', i === m));
      modeImgs.forEach((n, i) => n.classList.toggle('on', i <= m));
    }
  }
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  addEventListener('resize', onScroll);
  onScroll();

  // ---------- apparitions + compteurs ----------
  for (const n of $$('.sec-title, .tabs, .demo-wrap, .nums div, .foot p')) n.classList.add('reveal');
  const io = new IntersectionObserver((es) => {
    for (const e of es) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      const b = e.target.querySelector('[data-count]');
      if (b && !b.dataset.done) {
        b.dataset.done = 1;
        const to = +b.dataset.count, suf = b.dataset.suffix || '', t0 = performance.now();
        const step = (t) => {
          const k = Math.min(1, (t - t0) / 1200), v = Math.round(to * (1 - Math.pow(1 - k, 3)));
          b.textContent = v + suf;
          if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
      io.unobserve(e.target);
    }
  }, { threshold: 0.25 });
  $$('.reveal').forEach((n) => io.observe(n));

  // ---------- fond de l'accueil : des pixels qui flottent, plus nombreux près de la souris ----------
  const cv = $('#heroPx'), cx = cv.getContext('2d');
  const cols = ['#2f8cff', '#5aa5ff', '#1e5bd6', '#29adff', '#ff4f9a'];
  let px = [], W = 0, H = 0, mouse = { x: -999, y: -999 }, dpr = 1;
  function resize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const n = Math.round((W * H) / 9000);
    px = Array.from({ length: n }, () => ({ x: Math.random() * W, y: Math.random() * H, s: [4, 6, 8, 10][Math.floor(Math.random() * 4)], v: 0.15 + Math.random() * 0.5, c: cols[Math.floor(Math.random() * (Math.random() < 0.08 ? 5 : 4))], a: Math.random() * 6.28 }));
  }
  hero.addEventListener('pointermove', (e) => { const r = cv.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  hero.addEventListener('pointerleave', () => (mouse = { x: -999, y: -999 }));
  function frame(t) {
    if (scrollY < innerHeight * 1.2) {
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx.clearRect(0, 0, W, H);
      for (const p of px) {
        if (!reduce) { p.y -= p.v; p.a += 0.01; if (p.y < -12) { p.y = H + 12; p.x = Math.random() * W; } }
        const d = Math.hypot(p.x - mouse.x, p.y - mouse.y), near = Math.max(0, 1 - d / 220);
        const tw = 0.25 + 0.25 * Math.sin(p.a * 3 + t / 900) + near * 0.6;
        cx.globalAlpha = Math.max(0.05, Math.min(1, tw)) * (p.y / H < 0.75 ? 1 : 0.6);
        cx.fillStyle = p.c;
        const s = p.s * (1 + near * 0.8);
        cx.fillRect(Math.round(p.x - s / 2), Math.round(p.y - s / 2), Math.round(s), Math.round(s));
      }
    }
    requestAnimationFrame(frame);
  }
  addEventListener('resize', resize);
  resize();
  requestAnimationFrame(frame);
})();
