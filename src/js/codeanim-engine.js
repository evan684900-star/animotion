// Moteur « Animer avec du code » (pixel art). Le code de l'utilisateur tourne dans un Worker isolé :
// aucun accès à l'appli, arrêté s'il dure trop longtemps. Il dessine dans des tampons de pixels,
// une fois par frame, et le Worker renvoie les images.

/* Cette fonction est sérialisée et lancée telle quelle dans le Worker : elle ne doit rien utiliser d'extérieur. */
function workerMain() {
  // ---------------------------------------------------------------- police pixel 3×5
  const FONT = {
    A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110', E: '111100110100111', F: '111100110100100',
    G: '011100101101011', H: '101101111101101', I: '111010010010111', J: '001001001101010', K: '101101110101101', L: '100100100100111',
    M: '101111111101101', N: '110101101101101', O: '010101101101010', P: '110101110100100', Q: '010101101110011', R: '110101110101101',
    S: '011100010001110', T: '111010010010010', U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101',
    Y: '101101010010010', Z: '111001010100111', 0: '111101101101111', 1: '010110010010111', 2: '110001010100111', 3: '110001010001110',
    4: '101101111001001', 5: '111100110001110', 6: '011100111101111', 7: '111001010010010', 8: '111101111101111', 9: '111101111001110',
    ' ': '000000000000000', '!': '010010010000010', '?': '110001010000010', '.': '000000000000010', ',': '000000000010100',
    ':': '000010000010000', '-': '000000111000000', '+': '000010111010000', '/': '001001010100100', "'": '010010000000000',
    '(': '001010010010001', ')': '100010010010100', '=': '000111000111000', '<': '001010100010001', '>': '100010001010100',
    '*': '000101010101000', '#': '101111101111101', '%': '101001010100101', '♥': '000101111111010', '_': '000000000000111',
  };
  const NAMED = {
    noir: '#000000', black: '#000000', blanc: '#ffffff', white: '#ffffff', rouge: '#ff004d', red: '#ff004d', vert: '#00e436', green: '#00e436',
    bleu: '#29adff', blue: '#29adff', jaune: '#ffec27', yellow: '#ffec27', orange: '#ffa300', rose: '#ff77a8', pink: '#ff77a8',
    violet: '#7e2553', purple: '#7e2553', gris: '#83769c', gray: '#83769c', grey: '#83769c', cyan: '#7ef9ff', marron: '#ab5236', brown: '#ab5236',
  };

  onmessage = (ev) => {
    const { code, W0, H0, palette, maxFrames } = ev.data;
    let W = W0, H = H0, N = 12, FPS = null, sizeSet = false, seed = 1;
    const logs = [];
    let layers, cur, curName, order;

    // ---------------------------------------------------------- couleurs → entier 0xAABBGGRR (ordre du tampon)
    const cache = new Map();
    function col(c) {
      if (c === undefined) c = '#ffffff';
      if (c === null || c === false || c === 'transparent' || c === 'transparent') return 0;
      if (typeof c === 'number') {
        const p = palette[((Math.floor(c) % palette.length) + palette.length) % palette.length];
        return col(p || '#ffffff');
      }
      let v = cache.get(c);
      if (v !== undefined) return v;
      let s = String(c).trim().toLowerCase();
      if (NAMED[s]) s = NAMED[s];
      let m = /^#([0-9a-f]{3,8})$/.exec(s), r = 255, g = 255, b = 255, a = 255;
      if (m) {
        let h = m[1];
        if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('');
        r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
        if (h.length >= 8) a = parseInt(h.slice(6, 8), 16);
      } else if ((m = /^rgba?\(([^)]+)\)$/.exec(s))) {
        const p = m[1].split(',').map((x) => parseFloat(x));
        [r, g, b] = p; a = p[3] === undefined ? 255 : Math.round(p[3] <= 1 ? p[3] * 255 : p[3]);
      } else throw new Error(`Couleur inconnue « ${c} » (ex. '#ff004d', 'rouge', un numéro de la palette, ou 'transparent')`);
      v = (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
      cache.set(c, v);
      return v;
    }
    const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    const unpack = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
    const toHex = (v) => { const [r, g, b, a] = unpack(v); return '#' + hex2(r) + hex2(g) + hex2(b) + (a < 255 ? hex2(a) : ''); };

    // ---------------------------------------------------------- tampons (un par calque)
    function useLayer(name) {
      name = String(name || 'Code');
      if (!layers.has(name)) { layers.set(name, { buf: new Uint32Array(W * H), used: false }); if (!order.includes(name)) order.push(name); }
      cur = layers.get(name);
      curName = name;
    }
    function put(x, y, v) {
      x = Math.floor(x); y = Math.floor(y);
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const i = y * W + x, a = v >>> 24;
      cur.used = true;
      if (a === 255 || a === 0) { cur.buf[i] = a === 0 ? 0 : v; return; }
      // couleur semi-transparente : mélange avec ce qui est dessous
      const [r, g, b] = unpack(v), [r0, g0, b0, a0] = unpack(cur.buf[i]), k = a / 255, ao = a + a0 * (1 - k);
      const mixc = (c1, c0) => (ao ? (c1 * a + c0 * a0 * (1 - k)) / ao : 0);
      cur.buf[i] = ((Math.round(ao) << 24) | (Math.round(mixc(b, b0)) << 16) | (Math.round(mixc(g, g0)) << 8) | Math.round(mixc(r, r0))) >>> 0;
    }

    // ---------------------------------------------------------- hasard reproductible
    let rs = 1;
    const rand = () => { rs |= 0; rs = (rs + 0x6d2b79f5) | 0; let t = Math.imul(rs ^ (rs >>> 15), 1 | rs); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const hash2 = (x, y) => { let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
    const smooth = (t) => t * t * (3 - 2 * t);
    function noise(x, y = 0) {
      const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
      const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1), u = smooth(xf), v = smooth(yf);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

    // ---------------------------------------------------------- l'API (français + anglais)
    let configPass = true;
    const api = {
      W: 0, H: 0,
      frames(n) { if (configPass) N = Math.max(1, Math.min(maxFrames, Math.round(n))); },
      fps(v) { if (configPass) FPS = Math.max(1, Math.min(60, Math.round(v))); },
      taille(w, h) { if (configPass && !sizeSet) { W = Math.max(1, Math.min(512, Math.round(w))); H = Math.max(1, Math.min(512, Math.round(h ?? w))); sizeSet = true; } },
      graine(n) { seed = Math.round(n) | 0; },
      calque(name) { useLayer(name); },
      efface(c) { const v = c === undefined ? 0 : col(c); cur.buf.fill(v); cur.used = true; },
      fond(c) { api.efface(c); },
      px(x, y, c) { put(x, y, col(c)); },
      lit(x, y) { x = Math.floor(x); y = Math.floor(y); return x < 0 || y < 0 || x >= W || y >= H ? null : cur.buf[y * W + x] >>> 24 ? toHex(cur.buf[y * W + x]) : null; },
      rect(x, y, w, h, c) { const v = col(c); x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) put(x + i, y + j, v); },
      cadre(x, y, w, h, c) { const v = col(c); x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h); for (let i = 0; i < w; i++) { put(x + i, y, v); put(x + i, y + h - 1, v); } for (let j = 1; j < h - 1; j++) { put(x, y + j, v); put(x + w - 1, y + j, v); } },
      ligne(x0, y0, x1, y1, c) {
        const v = col(c); x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
        const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
        let err = dx + dy, guard = 0;
        for (;;) { put(x0, y0, v); if ((x0 === x1 && y0 === y1) || guard++ > 4096) break; const e2 = 2 * err; if (e2 >= dy) { err += dy; x0 += sx; } if (e2 <= dx) { err += dx; y0 += sy; } }
      },
      ellipse(cx, cy, rx, ry, c, plein = true) {
        const v = col(c);
        rx = Math.max(0.5, rx); ry = Math.max(0.5, ry);
        const inside = (x, y) => ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1;
        for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry); y++) for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx); x++) {
          if (!inside(x, y)) continue;
          if (plein || !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) put(x, y, v);
        }
      },
      disque(cx, cy, r, c) { api.ellipse(cx, cy, r, r, c, true); },
      cercle(cx, cy, r, c) { api.ellipse(cx, cy, r, r, c, false); },
      remplir(x, y, c) {
        x = Math.floor(x); y = Math.floor(y);
        if (x < 0 || y < 0 || x >= W || y >= H) return;
        const v = col(c), buf = cur.buf, target = buf[y * W + x];
        if (target === v) return;
        const st = [y * W + x];
        cur.used = true;
        while (st.length) { const i = st.pop(); if (buf[i] !== target) continue; buf[i] = v; const px = i % W; if (px > 0) st.push(i - 1); if (px < W - 1) st.push(i + 1); if (i >= W) st.push(i - W); if (i < W * (H - 1)) st.push(i + W); }
      },
      texte(s, x, y, c, k = 1) {
        const v = col(c); k = Math.max(1, Math.round(k));
        let cx = Math.round(x);
        for (const ch0 of String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()) {
          if (ch0 === '\n') { y += 6 * k; cx = Math.round(x); continue; }
          const g = FONT[ch0] || FONT['?'];
          for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++) if (g[j * 3 + i] === '1') for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) put(cx + i * k + a, Math.round(y) + j * k + b, v);
          cx += 4 * k;
        }
        return cx - Math.round(x);
      },
      largeurTexte(s, k = 1) { return Math.max(0, String(s).length * 4 * k - k); },
      sprite(rows, x, y, couleurs = {}, opts = {}) {
        if (typeof rows === 'string') rows = rows.split('\n');
        const flip = opts.miroir || opts.flip, k = Math.max(1, Math.round(opts.echelle || opts.scale || 1));
        rows.forEach((row, j) => [...row].forEach((ch, i) => {
          if (ch === '.' || ch === ' ') return;
          let c = couleurs[ch];
          if (c === undefined) c = /\d/.test(ch) ? +ch : '#ffffff';
          const v = col(c), ii = flip ? row.length - 1 - i : i;
          for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) put(Math.round(x) + ii * k + a, Math.round(y) + j * k + b, v);
        }));
      },
      trame(x, y, niveau) { return BAYER[(Math.floor(y) & 3) * 4 + (Math.floor(x) & 3)] / 16 < niveau; },
      hasard(a = 0, b = 1) { return a + rand() * (b - a); },
      hasardEntier(a, b) { return Math.floor(a + rand() * (b - a + 1)); },
      choix(list) { return list[Math.floor(rand() * list.length)]; },
      bruit: noise,
      mel(c1, c2, k) { const a = unpack(col(c1)), b = unpack(col(c2)); k = Math.max(0, Math.min(1, k)); return '#' + [0, 1, 2].map((i) => hex2(a[i] + (b[i] - a[i]) * k)).join('') + (a[3] < 255 || b[3] < 255 ? hex2(a[3] + (b[3] - a[3]) * k) : ''); },
      rgb(r, g, b, a) { return '#' + hex2(r) + hex2(g) + hex2(b) + (a === undefined ? '' : hex2(a <= 1 ? a * 255 : a)); },
      hsl(h, s = 100, l = 50) {
        h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
        const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
        return '#' + hex2(f(0) * 255) + hex2(f(8) * 255) + hex2(f(4) * 255);
      },
      lerp: (a, b, k) => a + (b - a) * k,
      limite: (v, a, b) => Math.max(a, Math.min(b, v)),
      distance: (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1),
      ondule: (t, v = 1) => Math.sin(t * Math.PI * 2) * v,
      log(...a) { if (logs.length < 200) logs.push(a.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')); },
      palette,
    };
    // alias anglais
    Object.assign(api, {
      images: api.frames, size: api.taille, seed: api.graine, layer: api.calque, clear: api.efface, background: api.fond, pixel: api.px, get: api.lit,
      rectLine: api.cadre, line: api.ligne, disc: api.disque, circle: api.cercle, fill: api.remplir, text: api.texte, textWidth: api.largeurTexte,
      dither: api.trame, tramé: api.trame, random: api.hasard, randomInt: api.hasardEntier, pick: api.choix, noise: api.bruit, mix: api.mel, clamp: api.limite, dist: api.distance, wave: api.ondule,
    });
    const MATH = { sin: Math.sin, cos: Math.cos, tan: Math.tan, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, round: Math.round, min: Math.min, max: Math.max, sqrt: Math.sqrt, pow: Math.pow, atan2: Math.atan2, PI: Math.PI, TAU: Math.PI * 2 };

    // ---------------------------------------------------------- compilation
    const names = [...Object.keys(api).filter((k) => k !== 'W' && k !== 'H'), ...Object.keys(MATH)];
    let fn;
    try {
      fn = new Function(...names, 'W', 'H', 'largeur', 'hauteur', 'f', 't', 'n', 'mem', 'console', '"use strict";\n' + code);
    } catch (e) {
      postMessage({ error: { message: 'Erreur de syntaxe : ' + e.message } });
      return;
    }
    // décalage des numéros de ligne dans la pile d'erreur
    let lineOffset = 2;
    try { new Function('"use strict";\nthrow new Error("x")')(); } catch (e) { const m = /<anonymous>:(\d+):\d+/.exec(e.stack || ''); if (m) lineOffset = +m[1] - 1; }
    const lineOf = (e) => { const m = /<anonymous>:(\d+):\d+/.exec(e.stack || ''); return m ? Math.max(1, +m[1] - lineOffset) : null; };
    const args = () => [...names.map((k) => (k in api ? api[k] : MATH[k])), W, H, W, H];
    const fakeConsole = { log: api.log, warn: api.log, error: api.log, info: api.log };

    function run(f, mem) {
      layers = new Map(); order = order || []; useLayer('Code');
      rs = (seed * 1000003 + f * 7919) | 0;
      fn(...args(), f, f / N, N, mem, fakeConsole);
    }
    // 1er passage : réglages (frames, fps, taille)
    try {
      order = [];
      run(0, {});
    } catch (e) {
      postMessage({ error: { message: e.message || String(e), line: lineOf(e) }, logs });
      return;
    }
    configPass = false;
    order = [];
    // chaque image est compressée dès qu'elle est calculée (même format que les cels du projet) :
    // 1000 images de 320×180 sur 3 calques prendraient sinon 700 Mo d'un coup
    const pack = (buf) => {
      const P = new Uint32Array(buf.buffer, buf.byteOffset, W * H), n = P.length, cap = n >> 1;
      let out = new Uint32Array(Math.min(cap, 4096)), o = 0, empty = true, i = 0;
      while (i < n) {
        const v = P[i];
        let j = i + 1;
        while (j < n && P[j] === v) j++;
        if (v >>> 24) empty = false;
        if (o + 2 > out.length) {
          if (o + 2 > cap) return { packed: true, w: W, h: H, empty: false, raw: P.slice() };
          const g = new Uint32Array(Math.min(cap, out.length * 2)); g.set(out); out = g;
        }
        out[o++] = j - i; out[o++] = v; i = j;
      }
      return empty ? { packed: true, w: W, h: H, empty: true } : { packed: true, w: W, h: H, empty: false, rle: out.slice(0, o) };
    };
    const mem = {}, frames = [];
    for (let f = 0; f < N; f++) {
      try { run(f, mem); } catch (e) {
        postMessage({ error: { message: `Frame ${f} : ${e.message || e}`, line: lineOf(e) }, logs });
        return;
      }
      const out = {};
      for (const [name, L] of layers) if (L.used) out[name] = pack(L.buf);
      frames.push(out);
      postMessage({ progress: f + 1, n: N }); // « toujours vivant » : le délai ne compte que les blocages
    }
    const transfer = frames.flatMap((o) => Object.values(o).map((p) => (p.rle || p.raw)?.buffer).filter(Boolean));
    postMessage({ ok: true, W, H, n: N, fps: FPS, sizeSet, order: order.filter((nm) => frames.some((fr) => fr[nm])), frames, logs }, transfer);
  };
}

let workerUrl = null;
/**
 * Exécute le code et renvoie { W, H, n, fps, order, frames: [{ calque: cel compressée (voir doc.js) }], logs }
 * ou { error: { message, line }, logs }.
 * timeout : arrêt si AUCUNE nouvelle image pendant ce temps (boucle infinie) ; maxTotal : durée maximale.
 */
export const MAX_CODE_FRAMES = 1200;
export function runCodeAnimation(code, { W, H, palette, maxFrames = MAX_CODE_FRAMES, timeout = 8000, maxTotal = 180000, onProgress } = {}) {
  workerUrl ||= URL.createObjectURL(new Blob([`(${workerMain.toString()})()`], { type: 'text/javascript' }));
  return new Promise((resolve) => {
    const w = new Worker(workerUrl);
    const stop = (message) => { clearTimeout(timer); clearTimeout(total); w.terminate(); resolve({ error: { message } }); };
    let timer = setTimeout(() => stop(`Le code a mis plus de ${timeout / 1000} s : boucle infinie, ou calcul trop lourd ?`), timeout);
    const total = setTimeout(() => stop(`Le calcul dure plus de ${maxTotal / 60000} min : réduis le nombre de frames ou la taille.`), maxTotal);
    w.onmessage = (e) => {
      const d = e.data;
      if (d.progress) {
        clearTimeout(timer);
        timer = setTimeout(() => stop(`La frame ${d.progress + 1} a mis plus de ${timeout / 1000} s : boucle infinie, ou calcul trop lourd ?`), timeout);
        onProgress?.(d.progress, d.n);
        return;
      }
      clearTimeout(timer);
      clearTimeout(total);
      w.terminate();
      resolve(d);
    };
    w.onerror = (e) => stop(e.message || 'Erreur dans le code');
    w.postMessage({ code: String(code), W0: W, H0: H, palette: palette && palette.length ? palette : ['#000000', '#ffffff'], maxFrames });
  });
}

/** Liste de l'API, pour l'aide de l'éditeur (et la coloration) */
export const API_DOC = [
  ['Réglages', [
    ['frames(n)', 'Nombre de frames de l’animation (défaut 12)'],
    ['fps(n)', 'Images par seconde'],
    ['taille(l, h)', 'Taille du dessin (pour un nouveau projet)'],
    ['calque("nom")', 'Dessine sur un autre calque (créé à la volée)'],
    ['graine(n)', 'Change le hasard (même graine = même résultat)'],
  ]],
  ['Variables', [
    ['f', 'Numéro de la frame (0, 1, 2…)'],
    ['n', 'Nombre de frames'],
    ['t', 'Avancement de 0 à 1 (boucle parfaite : t = f / n)'],
    ['W, H', 'Largeur et hauteur du dessin'],
    ['mem', 'Mémoire gardée d’une frame à l’autre (particules…)'],
    ['palette', 'Les couleurs de la palette (palette[0]…)'],
  ]],
  ['Dessin', [
    ['px(x, y, c)', 'Un pixel'],
    ['rect(x, y, l, h, c)', 'Rectangle plein'],
    ['cadre(x, y, l, h, c)', 'Contour de rectangle'],
    ['ligne(x1, y1, x2, y2, c)', 'Ligne'],
    ['disque(x, y, r, c)', 'Disque plein'],
    ['cercle(x, y, r, c)', 'Contour de cercle'],
    ['ellipse(x, y, rx, ry, c, plein)', 'Ellipse'],
    ['remplir(x, y, c)', 'Pot de peinture'],
    ['texte("txt", x, y, c, taille)', 'Texte en police pixel 3×5'],
    ['sprite([".##.", "#..#"], x, y, { "#": c }, { miroir, echelle })', 'Dessin en texte (chiffres = palette)'],
    ['efface(c) / fond(c)', 'Vide le calque (ou le remplit)'],
    ['lit(x, y)', 'Couleur d’un pixel (ou null)'],
  ]],
  ['Couleurs', [
    ['"#ff004d", "rouge", 3, "transparent"', 'Hexa, nom, numéro de palette ou effacer'],
    ['hsl(teinte, saturation, lumière)', 'Couleur arc-en-ciel'],
    ['rgb(r, v, b, a)', 'Couleur par composantes'],
    ['mel(c1, c2, k)', 'Mélange de deux couleurs (k de 0 à 1)'],
    ['trame(x, y, niveau)', 'Tramage (niveau 0 à 1) : vrai/faux'],
  ]],
  ['Maths', [
    ['hasard(a, b), hasardEntier(a, b), choix([…])', 'Hasard reproductible'],
    ['bruit(x, y)', 'Bruit doux de 0 à 1 (nuages, feu, eau)'],
    ['ondule(t, ampleur)', 'Va-et-vient : sin(t × 2π) × ampleur'],
    ['lerp(a, b, k), limite(v, a, b), distance(…)', 'Utilitaires'],
    ['sin, cos, abs, floor, round, min, max, PI, TAU…', 'Fonctions mathématiques'],
    ['log(…)', 'Affiche une valeur sous l’aperçu'],
  ]],
];
export const API_NAMES = ['frames', 'fps', 'taille', 'calque', 'graine', 'px', 'rect', 'cadre', 'ligne', 'disque', 'cercle', 'ellipse', 'remplir', 'texte', 'largeurTexte', 'sprite', 'efface', 'fond', 'lit', 'hsl', 'rgb', 'mel', 'trame', 'hasard', 'hasardEntier', 'choix', 'bruit', 'ondule', 'lerp', 'limite', 'distance', 'log',
  'images', 'size', 'seed', 'layer', 'clear', 'background', 'pixel', 'get', 'rectLine', 'line', 'disc', 'circle', 'fill', 'text', 'textWidth', 'dither', 'random', 'randomInt', 'pick', 'noise', 'mix', 'clamp', 'dist', 'wave'];
