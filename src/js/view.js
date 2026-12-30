import { app, emit, on, renderVersion } from './state.js';
import { drawFrame, setImageLoadCallback, drawShape, blendOf } from './render.js';
import { makeCanvas } from './util.js';
import { drawToolOverlay, viewExtra, liveShapes, isDrawing } from './tools.js';

const vp = document.getElementById('viewport');
const vctx = vp.getContext('2d');
const rulerTop = document.getElementById('rulerTop');
const rulerLeft = document.getElementById('rulerLeft');
let W = 0, H = 0, dpr = 1;

setImageLoadCallback(() => { renderVersion.n++; requestRender(); });

export const viewSize = () => ({ w: W, h: H });

// Quand l'interface est agrandie/réduite (zoom CSS), la taille affichée à l'écran (getBoundingClientRect)
// diffère de la taille de mise en page (clientWidth). k = affiché / mise en page. Tous les calculs
// (pan, zoom, dessin) se font en unités de mise en page ; on convertit la souris avec k.
function zoomRatio() {
  const r = vp.getBoundingClientRect();
  const k = vp.clientWidth ? r.width / vp.clientWidth : 1;
  return { r, k: k > 0 && Number.isFinite(k) ? k : 1 };
}

/** Position de la souris dans la zone de dessin (unités de mise en page) */
export function toLocal(clientX, clientY) {
  const { r, k } = zoomRatio();
  return { x: (clientX - r.left) / k, y: (clientY - r.top) / k, k };
}

export function screenToDoc(clientX, clientY) {
  const l = toLocal(clientX, clientY);
  return { x: (l.x - app.panX) / app.zoom, y: (l.y - app.panY) / app.zoom };
}

export function resizeViewport() {
  const wrap = vp.parentElement;
  const r = wrap.getBoundingClientRect();
  W = wrap.clientWidth || r.width;
  H = wrap.clientHeight || r.height;
  // pixels réels de l'écran par unité de mise en page (inclut le zoom CSS de l'interface)
  dpr = (window.devicePixelRatio || 1) * (W ? r.width / W : 1);
  vp.width = Math.max(1, Math.round(W * dpr));
  vp.height = Math.max(1, Math.round(H * dpr));
  for (const [c, w, h] of [[rulerTop, W, 20], [rulerLeft, 20, H]]) {
    c.width = Math.max(1, Math.round(w * dpr));
    c.height = Math.max(1, Math.round(h * dpr));
  }
  renderNow();
}

const PIXEL_ZOOMS = [0.125, 0.25, 0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96];

export function fitView() {
  const d = app.doc;
  if (!d || !W) return;
  const m = 48;
  let z = Math.min((W - m * 2) / d.width, (H - m * 2) / d.height);
  if (d.mode === 'pixel') z = [...PIXEL_ZOOMS].reverse().find((v) => v <= z) || PIXEL_ZOOMS[0];
  app.zoom = Math.max(0.02, z);
  centerView();
}

/** Mode tuile : dézoome si besoin pour voir le dessin et ses copies autour (environ 3 × 3) */
export function fitTiles() {
  const d = app.doc;
  if (!d || !W) return;
  const nx = app.tile.includes('x') ? 3 : 1, ny = app.tile.includes('y') ? 3 : 1;
  let z = Math.min((W - 48) / (d.width * nx), (H - 48) / (d.height * ny));
  if (d.mode === 'pixel') z = [...PIXEL_ZOOMS].reverse().find((v) => v <= z) || PIXEL_ZOOMS[0];
  if (app.zoom > z) {
    app.zoom = Math.max(0.02, z);
    centerView();
  }
}

export function centerView() {
  const d = app.doc;
  app.panX = Math.round((W - d.width * app.zoom) / 2);
  app.panY = Math.round((H - d.height * app.zoom) / 2);
  emit('status');
  requestRender();
}

export function setZoom(nz, cx = W / 2, cy = H / 2) {
  const dx = (cx - app.panX) / app.zoom;
  const dy = (cy - app.panY) / app.zoom;
  app.zoom = nz;
  app.panX = cx - dx * nz;
  app.panY = cy - dy * nz;
  if (app.mode === 'pixel') {
    app.panX = Math.round(app.panX);
    app.panY = Math.round(app.panY);
  }
  emit('status');
  requestRender();
}

export function zoomStep(dir, cx = W / 2, cy = H / 2) {
  let nz;
  if (app.mode === 'pixel') {
    const i = PIXEL_ZOOMS.findIndex((z) => z >= app.zoom - 1e-9);
    const cur = i < 0 ? PIXEL_ZOOMS.length - 1 : i;
    if (dir > 0) nz = PIXEL_ZOOMS[Math.min(PIXEL_ZOOMS.length - 1, PIXEL_ZOOMS[cur] > app.zoom + 1e-9 ? cur : cur + 1)];
    else nz = PIXEL_ZOOMS[Math.max(0, cur - 1)];
  } else nz = Math.max(0.05, Math.min(40, app.zoom * (dir > 0 ? 1.2 : 1 / 1.2)));
  setZoom(nz, cx, cy);
}

let pending = false;
/** Redessiner parce que quelque chose a peut-être changé : l'image gardée des calques est refaite */
export function requestRender() {
  renderVersion.n++;
  requestHover();
}
/** Redessiner seulement le curseur / les repères (survol de la souris) : l'image des calques gardée est réutilisée */
export function requestHover() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    renderNow();
  });
}

function renderNow() {
  renderView();
  renderRulers();
  schedulePrefetch();
}

// Gros projets : quand l'appli ne fait rien, on prépare (décompresse) les calques de la frame d'avant et d'après,
// pour que passer à la frame voisine soit instantané. Une cel à la fois, sans jamais gêner le dessin.
let prefetchTimer = 0, prefetchFor = '';
function schedulePrefetch() {
  const d = app.doc;
  if (!d || d.mode !== 'pixel' || app.playing || d.frames.length < 2) return;
  const key = d.frames[app.frameIndex]?.id;
  if (key === prefetchFor) return;
  prefetchFor = key;
  clearTimeout(prefetchTimer);
  const jobs = [];
  for (const fi of [app.frameIndex + 1, app.frameIndex - 1]) {
    const f = d.frames[fi];
    if (f) for (const l of d.layers) if (l.visible && d.hasContent(l.id, f.id)) jobs.push(d.key(l.id, f.id));
  }
  const idle = window.requestIdleCallback || ((fn) => setTimeout(() => fn({ timeRemaining: () => 8 }), 30));
  const run = (deadline) => {
    if (app.doc !== d || prefetchFor !== key || app.playing) return;
    while (jobs.length && deadline.timeRemaining() > 6) d.cels.get(jobs.shift());
    if (jobs.length) idle(run);
  };
  prefetchTimer = setTimeout(() => idle(run), 150);
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const checkers = {};
// pixel : petits carrés bien visibles ; dessin : grands carrés très discrets (pour ne pas ressembler à des pixels)
function checkerPattern(ctx, mode) {
  if (!checkers[mode]) {
    const [size, a, b] = mode === 'pixel' ? [8, '#161a22', '#1f2430'] : [24, '#181c25', '#1c212b'];
    const c = makeCanvas(size * 2, size * 2);
    const x = c.getContext('2d');
    x.fillStyle = a;
    x.fillRect(0, 0, size * 2, size * 2);
    x.fillStyle = b;
    x.fillRect(0, 0, size, size);
    x.fillRect(size, size, size, size);
    checkers[mode] = c;
  }
  return ctx.createPattern(checkers[mode], 'repeat');
}

let onionCanvas = null;
function drawOnion(ctx, T) {
  const d = app.doc;
  const n = d.frames.length;
  const fi = app.frameIndex;
  if (!onionCanvas) onionCanvas = makeCanvas(1, 1);
  if (onionCanvas.width !== vp.width || onionCanvas.height !== vp.height) {
    onionCanvas.width = vp.width;
    onionCanvas.height = vp.height;
  }
  const octx = onionCanvas.getContext('2d');
  const layer = (k, col, alpha) => {
    const idx = fi + k;
    if (idx < 0 || idx >= n) return;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.globalCompositeOperation = 'source-over';
    octx.clearRect(0, 0, onionCanvas.width, onionCanvas.height);
    drawFrame(octx, d, idx, T, undefined, false, true);
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.globalCompositeOperation = 'source-atop';
    octx.globalAlpha = 0.6;
    octx.fillStyle = col;
    octx.fillRect(0, 0, onionCanvas.width, onionCanvas.height);
    octx.globalAlpha = 1;
    octx.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(onionCanvas, 0, 0);
    ctx.restore();
  };
  const op = Math.max(0.05, Math.min(1, (app.onion.opacity ?? 40) / 100));
  for (let k = app.onion.before; k >= 1; k--) layer(-k, '#ff4d6d', op / k);
  for (let k = app.onion.after; k >= 1; k--) layer(k, css('--accent') || '#2f8cff', op / k);
}

// Pendant la lecture, chaque image affichée est gardée telle quelle (à la taille de l'écran) : à partir du 2e tour,
// plus besoin de décompresser et de recomposer tous les calques à chaque image (gros projets fluides).
const playCache = { key: '', map: new Map(), bytes: 0 };
const PLAY_CACHE_MAX = 320 * 1024 * 1024;
// la moindre modification (dessin, calque, durée…) rend les images gardées périmées
on('ui', () => playCache.map.size && clearPlayCache());
export function clearPlayCache() {
  playCache.map.clear();
  playCache.bytes = 0;
  playCache.key = '';
}
function renderView() {
  const ctx = vctx;
  const d0 = app.doc;
  const cacheable = app.playing && d0 && !(d0.mode === 'pixel' && app.tile);
  let cacheKey = null;
  if (cacheable) {
    cacheKey = [d0.frames[app.frameIndex]?.id, app.zoom, app.panX, app.panY, vp.width, vp.height, app.grid.checker, app.grid.bg, app.onion.enabled, app.showGrid, app.guides].join('|');
    const key = cacheKey.slice(cacheKey.indexOf('|'));
    if (playCache.key !== key) { clearPlayCache(); playCache.key = key; }
    const hit = playCache.map.get(cacheKey);
    if (hit) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(hit, 0, 0);
      return;
    }
  } else if (playCache.map.size) clearPlayCache();
  renderViewNow(ctx);
  if (cacheable && playCache.bytes + vp.width * vp.height * 4 <= PLAY_CACHE_MAX) {
    const c = makeCanvas(vp.width, vp.height);
    c.getContext('2d').drawImage(vp, 0, 0);
    playCache.map.set(cacheKey, c);
    playCache.bytes += vp.width * vp.height * 4;
  }
}
// Mode Dessin pendant un geste : tout ce qui ne bouge pas est gardé en deux images (dessous / dessus du calque actuel)
const liveCache = { key: '', below: null, above: null };
const staticCache = { key: '', doc: null, c: null };
function drawVectorLive(ctx, d, T, live) {
  const fr = d.frames[app.frameIndex];
  // calques transparents ou en mode de fusion : on garde le rendu complet, pour qu'il reste exact
  if (!fr || d.layers.some((l) => l.visible && (l.opacity < 1 || blendOf(l)))) return false;
  const li = d.layers.findIndex((l) => l.id === live.layerId);
  const cel = li >= 0 && d.cels.get(d.key(live.layerId, fr.id));
  if (!cel) return false;
  const key = [fr.id, live.layerId, [...live.ids].join(','), T.join(','), vp.width, vp.height, cel.shapes.length, d.layers.map((l) => (l.visible ? 1 : 0)).join('')].join('|');
  if (liveCache.key !== key) {
    const mk = () => { const c = makeCanvas(vp.width, vp.height), x = c.getContext('2d'); x.setTransform(...T); return [c, x]; };
    const [bc, bx] = mk(), [ac, ax] = mk();
    d.layers.forEach((l, i) => {
      const c = l.visible && d.cels.get(d.key(l.id, fr.id));
      if (!c) return;
      for (const s of c.shapes) {
        if (i < li || (i === li && !live.ids.has(s.id))) drawShape(bx, s);
        else if (i > li) drawShape(ax, s);
      }
    });
    Object.assign(liveCache, { key, below: bc, above: ac });
  }
  const flat = (c) => { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(c, 0, 0); ctx.restore(); };
  flat(liveCache.below);
  ctx.setTransform(...T);
  for (const s of cel.shapes) if (live.ids.has(s.id)) drawShape(ctx, s);
  flat(liveCache.above);
  return true;
}

/** Repères de composition : axes du milieu ou règle des tiers (jamais exportés) */
function drawGuides(ctx, ox, oy, dw, dh) {
  const at = app.guides === 'thirds' ? [1 / 3, 2 / 3] : [1 / 2];
  const p = new Path2D();
  for (const k of at) {
    const x = Math.round(ox + dw * k) + 0.5, y = Math.round(oy + dh * k) + 0.5;
    p.moveTo(x, oy); p.lineTo(x, oy + dh);
    p.moveTo(ox, y); p.lineTo(ox + dw, y);
  }
  ctx.save();
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke(p);
  ctx.lineWidth = 1; ctx.strokeStyle = '#ff7ce0'; ctx.stroke(p);
  ctx.restore();
}

function renderViewNow(ctx) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = css('--canvas-bg') || '#05070a';
  ctx.fillRect(0, 0, vp.width, vp.height);
  const d = app.doc;
  if (!d) return;
  const z = app.zoom * dpr;
  const ox = Math.round(app.panX * dpr);
  const oy = Math.round(app.panY * dpr);
  const dw = d.width * z, dh = d.height * z;

  // ombre du canevas
  ctx.fillStyle = 'rgba(0,0,0,.55)';
  ctx.fillRect(ox + 6 * dpr, oy + 6 * dpr, dw, dh);

  // mode tuile : le dessin se répète tout autour (un peu assombri pour repérer l'original)
  const tx = d.mode === 'pixel' && app.tile.includes('x'), ty = d.mode === 'pixel' && app.tile.includes('y');
  if (tx || ty) {
    const kx0 = tx ? Math.max(-8, Math.floor(-ox / dw)) : 0, kx1 = tx ? Math.min(8, Math.ceil((vp.width - ox) / dw)) : 0;
    const ky0 = ty ? Math.max(-8, Math.floor(-oy / dh)) : 0, ky1 = ty ? Math.min(8, Math.ceil((vp.height - oy) / dh)) : 0;
    const extra = viewExtra();
    for (let ky = ky0; ky <= ky1; ky++) for (let kx = kx0; kx <= kx1; kx++) {
      if (!kx && !ky) continue;
      const x0 = ox + kx * dw, y0 = oy + ky * dh;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, dw, dh);
      ctx.clip();
      if (app.grid.checker) {
        const pat = checkerPattern(ctx, d.mode);
        pat.setTransform(new DOMMatrix().translate(x0, y0).scale(dpr));
        ctx.fillStyle = pat;
      } else ctx.fillStyle = app.grid.bg;
      ctx.fillRect(x0, y0, dw, dh);
      drawFrame(ctx, d, app.frameIndex, [z, 0, 0, z, x0, y0], extra);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(0,0,0,.22)';
      ctx.fillRect(x0, y0, dw, dh);
      ctx.restore();
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, dw, dh);
  ctx.clip();
  if (app.grid.checker) {
    const pat = checkerPattern(ctx, d.mode);
    pat.setTransform(new DOMMatrix().translate(ox, oy).scale(dpr));
    ctx.fillStyle = pat;
  } else ctx.fillStyle = app.grid.bg;
  ctx.fillRect(ox, oy, dw, dh);
  const T = [z, 0, 0, z, ox, oy];
  if (app.onion.enabled && !app.playing) drawOnion(ctx, T);
  const live = d.mode === 'vector' ? liveShapes() : null;
  // animation en train d'être « redessinée » (reveal.js) : on montre l'image en cours, pas encore le vrai dessin
  if (app.reveal && app.reveal.frameId === d.frames[app.frameIndex]?.id) {
    ctx.save();
    ctx.setTransform(...T);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(app.reveal.canvas, 0, 0);
    ctx.restore();
  } else if (!(live && drawVectorLive(ctx, d, T, live))) {
    liveCache.key = '';
    // au repos (pas de geste, pas de sélection flottante) : l'image des calques est gardée, seul le curseur se redessine
    if (!app.floating && !isDrawing() && !app.playing) {
      const key = [d.frames[app.frameIndex]?.id, T.join(','), vp.width, vp.height, renderVersion.n].join('|');
      if (staticCache.key !== key || staticCache.doc !== d) {
        if (!staticCache.c || staticCache.c.width !== vp.width || staticCache.c.height !== vp.height) staticCache.c = makeCanvas(vp.width, vp.height);
        const sx = staticCache.c.getContext('2d');
        sx.setTransform(1, 0, 0, 1, 0, 0);
        sx.clearRect(0, 0, vp.width, vp.height);
        drawFrame(sx, d, app.frameIndex, T);
        staticCache.key = key;
        staticCache.doc = d;
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(staticCache.c, 0, 0);
      ctx.restore();
    } else drawFrame(ctx, d, app.frameIndex, T, viewExtra());
  }
  ctx.restore();

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (app.showGrid) drawGrid(ctx, z, ox, oy, dw, dh);
  if (app.guides) drawGuides(ctx, ox, oy, dw, dh);
  ctx.strokeStyle = 'rgba(' + (css('--accent-rgb') || '47,140,255') + ',.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox - 0.5, oy - 0.5, dw + 1, dh + 1);
  drawToolOverlay(ctx, z, ox, oy, dpr);
}

const rgba = (hex, a) => {
  const n = parseInt(String(hex).replace('#', ''), 16) || 0;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
};

/** Pas de la grille en mode dessin (en unités du document) */
export function gridStep() {
  if (app.grid.step > 0) return app.grid.step;
  let step = 25;
  while (step * app.zoom < 14) step *= 2;
  return step;
}

function drawGrid(ctx, z, ox, oy, dw, dh) {
  const d = app.doc;
  const g = app.grid;
  const op = g.opacity / 50;
  const minorCol = rgba(g.color, (d.mode === 'pixel' ? 0.16 : 0.1) * op);
  const majorCol = g.majorColor ? rgba(g.majorColor, 0.38 * op) : `rgba(${css('--accent-rgb') || '47,140,255'},${Math.min(1, 0.38 * op)})`;
  const x0 = Math.max(0, Math.floor(-ox / z)), x1 = Math.min(d.width, Math.ceil((vp.width - ox) / z));
  const y0 = Math.max(0, Math.floor(-oy / z)), y1 = Math.min(d.height, Math.ceil((vp.height - oy) / z));
  const line = (step, color) => {
    ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const sx = Math.round(ox + x * z) + 0.5;
      ctx.moveTo(sx, Math.max(oy, 0));
      ctx.lineTo(sx, Math.min(oy + dh, vp.height));
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const sy = Math.round(oy + y * z) + 0.5;
      ctx.moveTo(Math.max(ox, 0), sy);
      ctx.lineTo(Math.min(ox + dw, vp.width), sy);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  const dots = (step, color, major) => {
    if (step * z < 6) return;
    const r = major || step * z >= 16 ? 1 : 0;
    ctx.fillStyle = color;
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
        ctx.fillRect(Math.round(ox + x * z) - r, Math.round(oy + y * z) - r, r * 2 + 1, r * 2 + 1);
      }
    }
  };
  const draw = (step, color, major) => (g.style === 'dots' ? dots(step, color.replace(/[\d.]+\)$/, (m) => Math.min(1, parseFloat(m) * (major ? 2.2 : 3.5)) + ')'), major) : line(step, color));
  if (d.mode === 'pixel') {
    if (g.pixelLines && z >= 5 * dpr) draw(1, minorCol, false);
    if (app.gridMajor > 1 && z * app.gridMajor >= 8) draw(app.gridMajor, majorCol, true);
  } else {
    const step = gridStep();
    if (step * z >= 4) draw(step, minorCol, false);
    if (g.subdiv > 1) draw(step * g.subdiv, majorCol, true);
  }
}

function renderRulers() {
  if (!app.showRulers || !app.doc) return;
  const accent = css('--accent') || '#2f8cff';
  const pick = () => {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    return steps.find((s) => s * app.zoom >= 48) || 10000;
  };
  const step = pick();
  const minor = step / (step % 5 === 0 ? 5 : 2);
  for (const horiz of [true, false]) {
    const c = horiz ? rulerTop : rulerLeft;
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = css('--bg2') || '#0b0e14';
    ctx.fillRect(0, 0, c.width, c.height);
    const len = horiz ? W : H;
    const pan = horiz ? app.panX : app.panY;
    const start = Math.floor(-pan / app.zoom / minor) * minor;
    const end = (len - pan) / app.zoom;
    ctx.strokeStyle = '#3a4560';
    ctx.fillStyle = '#7f8ba3';
    ctx.font = '9px Segoe UI, sans-serif';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let v = start; v <= end; v += minor) {
      const p = Math.round(pan + v * app.zoom) + 0.5;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      const t = major ? 10 : 5;
      if (horiz) {
        ctx.moveTo(p, 20);
        ctx.lineTo(p, 20 - t);
      } else {
        ctx.moveTo(20, p);
        ctx.lineTo(20 - t, p);
      }
      if (major) {
        const label = String(Math.round(v));
        if (horiz) ctx.fillText(label, p + 3, 9);
        else {
          ctx.save();
          ctx.translate(9, p - 3);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(label, 0, 0);
          ctx.restore();
        }
      }
    }
    ctx.stroke();
    // limites du document
    const a = pan, b = pan + (horiz ? app.doc.width : app.doc.height) * app.zoom;
    ctx.fillStyle = `rgba(${css('--accent-rgb') || '47,140,255'},.12)`;
    if (horiz) ctx.fillRect(a, 0, b - a, 20);
    else ctx.fillRect(0, a, 20, b - a);
    if (app.hover) {
      const hp = pan + (horiz ? app.hover.x : app.hover.y) * app.zoom;
      ctx.strokeStyle = accent;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(hp, 0);
        ctx.lineTo(hp, 20);
      } else {
        ctx.moveTo(0, hp);
        ctx.lineTo(20, hp);
      }
      ctx.stroke();
    }
  }
}
