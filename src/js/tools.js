import { app, hooks, curLayer, curFrame, refreshUI, emit } from './state.js';
import { requestRender, requestHover, screenToDoc, gridStep, viewSize } from './view.js';

// Magnétisme : en mode dessin, arrondit un point (ou un déplacement) au pas de la grille
const snapOn = () => app.mode === 'vector' && app.grid.snap;
const snapV = (v) => {
  if (!snapOn()) return v;
  const s = gridStep();
  return Math.round(v / s) * s;
};
import { pushHistory, celEntry, samePixels } from './history.js';
import { makeCanvas, ctx2d, hexToRgba, rgbToHex, clamp, cloneCanvas, scaleNearest } from './util.js';
import { shapePath, compositeFrame, bbox } from './render.js';
import { newId } from './doc.js';
import { toast, form } from './dialogs.js';
import { measurePixelText, drawPixelText } from './pixelfont.js';
import { setColor, recentColor } from './actions.js';

export const TOOL_DEFS = {
  pointer: { label: 'Pointeur', icon: 'pointer', key: 'V' },
  hand: { label: 'Main', icon: 'hand', key: 'H' },
  pencil: { label: 'Crayon', icon: 'pencil', key: 'B' },
  brush: { label: 'Pinceau', icon: 'brush', key: 'B' },
  eraser: { label: 'Gomme', icon: 'eraser', key: 'E' },
  bucket: { label: 'Remplissage', icon: 'bucket', key: 'G' },
  gradient: { label: 'Dégradé', icon: 'gradient', key: 'D' },
  picker: { label: 'Pipette', icon: 'picker', key: 'I' },
  line: { label: 'Ligne', icon: 'line', key: 'L' },
  rect: { label: 'Rectangle', icon: 'rect', key: 'R' },
  ellipse: { label: 'Ellipse', icon: 'ellipse', key: 'O' },
  select: { label: 'Sélection', icon: 'select', key: 'M' },
  wand: { label: 'Baguette magique', icon: 'wand', key: 'W' },
  lasso: { label: 'Lasso', icon: 'lasso', key: 'Q' },
  text: { label: 'Texte', icon: 'text', key: 'T' },
};
export const toolsFor = (mode) =>
  mode === 'pixel'
    ? ['pointer', 'hand', 'pencil', 'eraser', 'bucket', 'gradient', 'picker', 'line', 'rect', 'ellipse', 'text', 'select', 'lasso', 'wand']
    : ['pointer', 'hand', 'brush', 'eraser', 'bucket', 'picker', 'line', 'rect', 'ellipse', 'text', 'select', 'lasso'];
// outils qui manipulent la sélection
export const isSelTool = (t = app.tool) => t === 'select' || t === 'pointer' || t === 'wand' || t === 'lasso';

export function setTool(t) {
  if (t === 'pencil' && app.mode === 'vector') t = 'brush';
  if (t === 'brush' && app.mode === 'pixel') t = 'pencil';
  if (app.tool === t) return;
  if (app.mode === 'pixel' && !isSelTool(t)) commitFloating();
  app.tool = t;
  refreshUI();
  requestRender();
}

function editable() {
  const l = curLayer();
  if (!l.visible) {
    toast('Ce calque est masqué — affiche-le pour dessiner dessus', 'warn');
    return false;
  }
  if (l.locked) {
    toast('Ce calque est verrouillé', 'warn');
    return false;
  }
  return true;
}

// --- Calque « Tout » : la sélection agit sur tous les calques visibles et non verrouillés à la fois
export const multiOn = () => app.mode === 'pixel' && !!app.allLayers;
const multiLayers = () => app.doc.layers.filter((l) => l.visible && !l.locked);
function selEditable() {
  if (!multiOn()) return editable();
  if (!multiLayers().length) {
    toast('Tous les calques sont masqués ou verrouillés', 'warn');
    return false;
  }
  return true;
}
/** Une seule entrée d'historique pour plusieurs cels modifiées ensemble */
function commitMulti(list, frameId, sels = null) {
  const items = [];
  for (const { layerId, before } of list) {
    const after = celCtx(layerId, frameId).getImageData(0, 0, W(), H());
    if (!samePixels(before, after)) items.push(celEntry(layerId, frameId, before, after));
    app.doc.updateFlag(layerId, frameId);
  }
  if (items.length) pushHistory(withSel({ undo: () => items.forEach((it) => it.undo()), redo: () => items.forEach((it) => it.redo()), bytes: items.reduce((n, it) => n + it.bytes, 0) }, sels));
  refreshUI();
}
/** Redimensionne les pixels flottants (toujours depuis l'image d'origine pour ne rien abîmer) */
export function scaleFloat(f, w, h) {
  f.src ||= f.canvas;
  if (f.mask) f.maskSrc ||= f.mask;
  f.canvas = scaleNearest(f.src, w, h);
  if (f.maskSrc) f.mask = scaleNearest(f.maskSrc, w, h);
  for (const p of f.parts || []) {
    p.src ||= p.canvas;
    p.canvas = scaleNearest(p.src, w, h);
  }
}

// ---------------------------------------------------------------- Gestes
let active = null;
export function pointerDown(e) {
  if (active) return; // deuxième doigt ou deuxième bouton : le geste en cours continue
  const p = screenToDoc(e.clientX, e.clientY);
  active = (app.mode === 'pixel' ? pixelDown : vectorDown)(p, e) || null;
  requestRender();
}
export function pointerMove(e) {
  // bouton relâché hors de la fenêtre sans qu'on l'ait su : on termine le geste au lieu de coller à la souris
  if (active && e.buttons === 0) pointerUp(e);
  const p = screenToDoc(e.clientX, e.clientY);
  app.hover = p;
  if (active?.move) {
    active.move(p, e);
    requestRender();
  } else requestHover();
}
export function pointerUp(e) {
  if (active?.up) active.up(screenToDoc(e.clientX, e.clientY), e);
  active = null;
  requestRender();
}
export const isDrawing = () => !!active;
/**
 * Mode Dessin, pendant un geste : les traits qui bougent (le trait qu'on trace, ou la sélection qu'on déplace).
 * La vue garde tout le reste en image et ne redessine qu'eux : fluide même avec des milliers de traits.
 */
export function liveShapes() {
  if (!active || app.mode !== 'vector' || app.marquee || app.lasso) return null;
  const cel = app.doc.cels.get(app.doc.key(curLayer().id, curFrame().id));
  if (!cel?.shapes.length) return null;
  if (['brush', 'line', 'rect', 'ellipse'].includes(app.tool)) return { layerId: curLayer().id, ids: new Set([cel.shapes[cel.shapes.length - 1].id]) };
  if ((app.tool === 'pointer' || app.tool === 'select' || app.tool === 'lasso') && app.vsel.size) return { layerId: curLayer().id, ids: new Set(app.vsel) };
  return null;
}

function pickColor(x, y, secondary) {
  const d = app.doc;
  x = Math.floor(x);
  y = Math.floor(y);
  if (tileX()) x = ((x % d.width) + d.width) % d.width;
  if (tileY()) y = ((y % d.height) + d.height) % d.height;
  if (x < 0 || y < 0 || x >= d.width || y >= d.height) return;
  // la pipette prend aussi les couleurs d'un calque de référence (photo, croquis)
  const c = compositeFrame(d, app.frameIndex, 1, null, true);
  const px = c.getContext('2d').getImageData(x, y, 1, 1).data;
  if (px[3] === 0) return;
  setColor(rgbToHex(px[0], px[1], px[2]), secondary);
}

// ================================================================ PIXEL
const W = () => app.doc.width;
const H = () => app.doc.height;
function celCtx(layerId = curLayer().id, frameId = curFrame().id) {
  return ctx2d(app.doc.getCel(layerId, frameId));
}
/** Le cadre de sélection s'annule et se rétablit avec les pixels : sels = [avant, après] */
function withSel(entry, sels) {
  if (!sels) return entry;
  const [a, b] = sels;
  return { ...entry, undo: () => { entry.undo(); app.sel = a; }, redo: () => { entry.redo(); app.sel = b; } };
}
function commitPixel(before, layerId = curLayer().id, frameId = curFrame().id, sels = null) {
  const after = celCtx(layerId, frameId).getImageData(0, 0, W(), H());
  // rien n'a changé (simple clic, objet reposé au même endroit) : pas d'annulation vide
  if (!samePixels(before, after)) pushHistory(withSel(celEntry(layerId, frameId, before, after), sels));
  app.doc.updateFlag(layerId, frameId);
  refreshUI();
}

// « Couleur » transparente : peindre avec = effacer
export const TRANSPARENT = 'transparent';
// Mode tuile : ce qui dépasse d'un bord réapparaît de l'autre côté
export const tileX = () => app.mode === 'pixel' && app.tile.includes('x');
export const tileY = () => app.mode === 'pixel' && app.tile.includes('y');
function splitAxis(v, len, N) {
  if (len >= N) return [[0, N]];
  v = ((v % N) + N) % N;
  return v + len <= N ? [[v, len]] : [[v, N - v], [0, v + len - N]];
}
function wrapRects(x, y, w, h, fn) {
  const tx = tileX(), ty = tileY();
  if (!tx && !ty) return fn(x, y, w, h);
  for (const [a, c] of tx ? splitAxis(x, w, W()) : [[x, w]]) for (const [b, d] of ty ? splitAxis(y, h, H()) : [[y, h]]) fn(a, b, c, d);
}
/** Symétrie en direct : appelle fn pour le rectangle et ses reflets (axes au centre du dessin) */
function symRects(x, y, w, h, fn0) {
  const fn = (a, b, c, d) => wrapRects(a, b, c, d, fn0);
  fn(x, y, w, h);
  if (app.mode !== 'pixel') return;
  const mx = W() - x - w, my = H() - y - h;
  if (app.symH && mx !== x) fn(mx, y, w, h);
  if (app.symV && my !== y) fn(x, my, w, h);
  if (app.symH && app.symV && mx !== x && my !== y) fn(mx, my, w, h);
}
function paintRect(ctx, x, y, w, h, color) {
  if (color === TRANSPARENT) symRects(x, y, w, h, (a, b, c, d) => ctx.clearRect(a, b, c, d));
  else {
    ctx.fillStyle = color;
    symRects(x, y, w, h, (a, b, c, d) => ctx.fillRect(a, b, c, d));
  }
}

// ---------------------------------------------------------- formes du crayon (pixel art)
export const PIXEL_BRUSHES = [
  ['square', '■', 'Carré'], ['round', '●', 'Rond'], ['diamond', '◆', 'Losange'], ['cross', '✚', 'Croix'],
  ['slash', '╱', 'Diagonale ╱'], ['backslash', '╲', 'Diagonale ╲'], ['hline', '━', 'Trait horizontal'], ['vline', '┃', 'Trait vertical'],
  ['dither', '▦', 'Tramé (un pixel sur deux)'], ['spray', '∴', 'Aérographe'],
];
/** Le pixel (i, j) de la grille s × s fait-il partie de la forme ? (x, y = position réelle, pour le tramé) */
export function inBrush(kind, s, i, j, x = 0, y = 0) {
  if (s <= 1 && kind !== 'spray') return kind !== 'dither' || (x + y) % 2 === 0;
  const c = (s - 1) / 2, di = i - c, dj = j - c, t = Math.max(0.5, s / 6);
  switch (kind) {
    case 'round': return di * di + dj * dj <= (s / 2) * (s / 2) + 0.25;
    case 'diamond': return Math.abs(di) + Math.abs(dj) <= s / 2;
    case 'cross': return Math.abs(di) <= t || Math.abs(dj) <= t;
    case 'slash': return Math.abs(di + dj) <= t;
    case 'backslash': return Math.abs(di - dj) <= t;
    case 'hline': return Math.abs(dj) <= Math.max(0, s / 10);
    case 'vline': return Math.abs(di) <= Math.max(0, s / 10);
    case 'dither': return di * di + dj * dj <= (s / 2) * (s / 2) + 0.25 && (x + y) % 2 === 0;
    case 'spray': return di * di + dj * dj <= (s / 2) * (s / 2) + 0.25 && Math.random() < 0.12;
    default: return true;
  }
}
const stampPx = (...a) => stamp(...a);
// ---------------------------------------------------------------- Ombrage (comme l'encre d'ombrage d'Aseprite)
const lumOf = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
function hsOf(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 510;
  const s = d === 0 ? 0 : d / 255 / (1 - Math.abs(2 * l - 1) || 1);
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s];
}
/**
 * Couleur voisine dans la palette : on part de la couleur de la palette la plus proche, puis on prend la suivante
 * plus claire (dir = 1) ou plus sombre (dir = -1) parmi les couleurs de la même famille (même teinte, ou les gris).
 */
export function shadeColor(rgb, dir, palette = app.palette) {
  const pal = palette.filter((c) => c && c !== TRANSPARENT).map((c) => { const [r, g, b] = hexToRgba(c); return { c, r, g, b, l: lumOf(r, g, b), hs: hsOf(r, g, b) }; });
  if (!pal.length) return null;
  const [r, g, b] = rgb;
  let p0 = pal[0], best = Infinity;
  for (const q of pal) {
    const dd = (q.r - r) ** 2 + (q.g - g) ** 2 + (q.b - b) ** 2;
    if (dd < best) { best = dd; p0 = q; }
  }
  const gray = p0.hs[1] < 0.15;
  const fam = pal.filter((q) => q === p0 || (gray ? q.hs[1] < 0.15 : q.hs[1] >= 0.12 && Math.min(Math.abs(q.hs[0] - p0.hs[0]), 360 - Math.abs(q.hs[0] - p0.hs[0])) <= 40));
  const next = fam.filter((q) => (dir > 0 ? q.l > p0.l + 1 : q.l < p0.l - 1)).sort((u, v) => (dir > 0 ? u.l - v.l : v.l - u.l))[0];
  return next ? next.c : null;
}
/** Tampon du crayon en mode ombrage : chaque pixel n'est ombré qu'une fois par trait, d'après sa couleur d'origine */
function shadeStamper(ctx, before, dir) {
  const done = new Set(), cache = new Map(), D = before.data, w = before.width, h = before.height;
  const one = (a, b) => {
    if (a < 0 || b < 0 || a >= w || b >= h) return;
    const k = b * w + a;
    if (done.has(k)) return;
    done.add(k);
    const o = k * 4;
    if (!D[o + 3]) return; // les pixels vides restent vides
    const key = (D[o] << 16) | (D[o + 1] << 8) | D[o + 2];
    if (!cache.has(key)) cache.set(key, shadeColor([D[o], D[o + 1], D[o + 2]], dir));
    const c = cache.get(key);
    if (!c) return;
    ctx.fillStyle = c;
    ctx.fillRect(a, b, 1, 1);
  };
  const cover = (a, b, cw, ch) => { for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) one(a + i, b + j); };
  return (c, x, y) => {
    const s = app.pixelSize, o = Math.floor((s - 1) / 2), kind = app.pixelBrush || 'square';
    for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
      const px = x - o + i, py = y - o + j;
      if (kind !== 'square' && !inBrush(kind, s, i, j, px, py)) continue;
      symRects(px, py, 1, 1, cover);
    }
  };
}
function stamp(ctx, x, y, erase, color) {
  const s = app.pixelSize, o = Math.floor((s - 1) / 2), kind = app.pixelBrush || 'square';
  const clear = erase || color === TRANSPARENT;
  if (!clear) ctx.fillStyle = color;
  const put = clear ? (a, b, c, d) => ctx.clearRect(a, b, c, d) : (a, b, c, d) => ctx.fillRect(a, b, c, d);
  if (kind === 'square') return symRects(x - o, y - o, s, s, put);
  for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
    const px = x - o + i, py = y - o + j;
    if (!inBrush(kind, s, i, j, px, py)) continue;
    symRects(px, py, 1, 1, put);
  }
}

function bresenham(x0, y0, x1, y1, fn) {
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    fn(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

function constrain(tool, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  if (tool === 'line') {
    if (Math.abs(dx) > 2 * Math.abs(dy)) return [x1, y0];
    if (Math.abs(dy) > 2 * Math.abs(dx)) return [x0, y1];
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    return [x0 + Math.sign(dx) * m, y0 + Math.sign(dy) * m];
  }
  const m = Math.max(Math.abs(dx), Math.abs(dy));
  return [x0 + (Math.sign(dx) || 1) * m, y0 + (Math.sign(dy) || 1) * m];
}

function pixelShape(ctx, tool, x0, y0, x1, y1, color) {
  if (tool === 'line') return bresenham(x0, y0, x1, y1, (a, b) => stamp(ctx, a, b, false, color));
  const l = Math.min(x0, x1), r = Math.max(x0, x1), t = Math.min(y0, y1), b = Math.max(y0, y1);
  const fill = app.fillShapes ? app.color2 : null;
  if (tool === 'rect') {
    if (fill) paintRect(ctx, l, t, r - l + 1, b - t + 1, fill);
    const st = (a, c) => stamp(ctx, a, c, false, color);
    bresenham(l, t, r, t, st);
    bresenham(r, t, r, b, st);
    bresenham(r, b, l, b, st);
    bresenham(l, b, l, t, st);
    return;
  }
  // ellipse
  const cx = (l + r + 1) / 2, cy = (t + b + 1) / 2, rx = (r - l + 1) / 2, ry = (b - t + 1) / 2;
  const inside = (px, py) => {
    const dx = (px + 0.5 - cx) / rx, dy = (py + 0.5 - cy) / ry;
    return dx * dx + dy * dy <= 1.0001;
  };
  for (let py = t; py <= b; py++) {
    for (let px = l; px <= r; px++) {
      if (!inside(px, py)) continue;
      const edge = !inside(px - 1, py) || !inside(px + 1, py) || !inside(px, py - 1) || !inside(px, py + 1);
      if (edge) stamp(ctx, px, py, false, color);
      else if (fill) paintRect(ctx, px, py, 1, 1, fill);
    }
  }
}

function floodFill(ctx, x, y, rgba) {
  const w = W(), h = H();
  const img = ctx.getImageData(0, 0, w, h);
  const d = new Uint32Array(img.data.buffer);
  const target = d[y * w + x];
  const rep = new Uint32Array(new Uint8ClampedArray(rgba).buffer)[0];
  if (target === rep) return;
  if (tileX() || tileY()) {
    // mode tuile : le remplissage traverse les bords
    const tx = tileX(), ty = tileY(), st = [y * w + x];
    d[y * w + x] = rep;
    while (st.length) {
      const i = st.pop(), px = i % w, py = (i - px) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let nx = px + dx, ny = py + dy;
        if (nx < 0 || nx >= w) { if (!tx) continue; nx = (nx + w) % w; }
        if (ny < 0 || ny >= h) { if (!ty) continue; ny = (ny + h) % h; }
        const j = ny * w + nx;
        if (d[j] !== target) continue;
        d[j] = rep;
        st.push(j);
      }
    }
    ctx.putImageData(img, 0, 0);
    return;
  }
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop();
    let px = stack.pop();
    let i = py * w + px;
    while (px > 0 && d[i - 1] === target) { px--; i--; }
    let up = false, down = false;
    while (px < w && d[i] === target) {
      d[i] = rep;
      if (py > 0) {
        if (d[i - w] === target) { if (!up) { stack.push(px, py - 1); up = true; } } else up = false;
      }
      if (py < h - 1) {
        if (d[i + w] === target) { if (!down) { stack.push(px, py + 1); down = true; } } else down = false;
      }
      px++;
      i++;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Alt maintenu avec un outil de dessin : pipette le temps d'un clic */
const altPick = (e) => e.altKey && !isSelTool() && app.tool !== 'text' && app.tool !== 'hand';
let lastPoint = null;
function pixelDown(p, e) {
  const x = Math.floor(p.x), y = Math.floor(p.y);
  const alt = e.button === 2;
  const color = alt ? app.color2 : app.color;
  const tool = altPick(e) ? 'picker' : app.tool;
  if (tool === 'picker') {
    pickColor(x, y, alt);
    return { move: (q) => pickColor(q.x, q.y, alt) };
  }
  if (tool === 'pointer') {
    const h = handleAt(p);
    return h ? (h.id === 'rot' ? pixelRotate(p) : pixelResize(h)) : pixelSelectDown(x, y, e);
  }
  if (tool === 'select') return pixelSelectDown(x, y, e);
  if (tool === 'lasso') return pixelLassoDown(p, e);
  if (tool === 'text') { if (editable()) textAt(p); return null; }
  if (tool === 'wand') {
    // glisser dans la sélection la déplace ; un simple clic fait une nouvelle sélection
    const mod = e.shiftKey || e.altKey || e.ctrlKey;
    const inside = app.floating ? inRect(x, y, floatRect(app.floating)) : app.sel && inRect(x, y, app.sel);
    if (!mod && inside && selEditable()) {
      let drag = null;
      return {
        move(q) {
          if (!drag) {
            if (Math.floor(q.x) === x && Math.floor(q.y) === y) return;
            if (!app.floating) lift();
            drag = dragFloating(x, y);
          }
          drag.move(q);
        },
        up() {
          if (!drag) wandClick(x, y, e);
          refreshUI();
        },
      };
    }
    return wandClick(x, y, e);
  }
  // sélection encore en main (flèches, miroir… avec le crayon choisi) : on la pose avant de dessiner
  commitFloating();
  if (!editable()) return null;
  const ctx = celCtx();
  const before = ctx.getImageData(0, 0, W(), H());
  const layerId = curLayer().id, frameId = curFrame().id;

  if (tool === 'pencil' || tool === 'eraser') {
    const erase = tool === 'eraser';
    let lx = x, ly = y;
    // ombrage : chaque pixel déjà dessiné passe à la couleur voisine de la palette (plus claire / plus sombre)
    const shade = !erase && app.shading ? shadeStamper(ctx, before, alt ? -1 : 1) : null;
    const stamp = shade || stampPx;
    // « pixel perfect » : à main levée, on enlève les pixels en escalier (les coins en L) du trait
    const pp = app.pixelPerfect && app.pixelSize === 1 && !erase && !shade;
    const path = [], painted = new Map();
    const restore = (px, py) => symRects(px, py, 1, 1, (a, b) => {
      if (a >= 0 && b >= 0 && a < W() && b < H()) ctx.putImageData(before, 0, 0, a, b, 1, 1);
    });
    const plot = (a, b) => {
      if (!pp) return stamp(ctx, a, b, erase, color);
      const last = path[path.length - 1];
      if (last && last[0] === a && last[1] === b) return;
      stamp(ctx, a, b, erase, color);
      const k = a + ',' + b;
      painted.set(k, (painted.get(k) || 0) + 1);
      path.push([a, b]);
      if (path.length >= 3) {
        const [p0, p1, p2] = path.slice(-3);
        const corner = (p0[0] === p1[0] || p0[1] === p1[1]) && (p1[0] === p2[0] || p1[1] === p2[1]) && p0[0] !== p2[0] && p0[1] !== p2[1];
        if (corner) {
          const k1 = p1[0] + ',' + p1[1], n = painted.get(k1) - 1;
          if (n <= 0) {
            painted.delete(k1);
            restore(p1[0], p1[1]);
          } else painted.set(k1, n);
          path.splice(path.length - 2, 1);
        }
      }
    };
    if (e.shiftKey && lastPoint) bresenham(lastPoint.x, lastPoint.y, x, y, (a, b) => stamp(ctx, a, b, erase, color));
    else plot(x, y);
    lastPoint = { x, y };
    return {
      move(q) {
        const nx = Math.floor(q.x), ny = Math.floor(q.y);
        if (nx === lx && ny === ly) return;
        bresenham(lx, ly, nx, ny, plot);
        lx = nx;
        ly = ny;
        lastPoint = { x: nx, y: ny };
      },
      up() {
        commitPixel(before, layerId, frameId);
        if (!erase && !shade) recentColor(color);
      },
    };
  }
  if (tool === 'gradient') return gradientDown(p, e, ctx, before, layerId, frameId);
  if (tool === 'bucket') {
    let bx = x, by = y;
    if (tileX()) bx = ((bx % W()) + W()) % W();
    if (tileY()) by = ((by % H()) + H()) % H();
    if (bx < 0 || by < 0 || bx >= W() || by >= H()) return null;
    floodFill(ctx, bx, by, color === TRANSPARENT ? [0, 0, 0, 0] : hexToRgba(color));
    commitPixel(before, layerId, frameId);
    recentColor(color);
    return null;
  }
  // ligne / rectangle / ellipse avec aperçu en direct
  const draw = (q, ev) => {
    ctx.putImageData(before, 0, 0);
    let ex = Math.floor(q.x), ey = Math.floor(q.y);
    if (ev.shiftKey) [ex, ey] = constrain(tool, x, y, ex, ey);
    pixelShape(ctx, tool, x, y, ex, ey, color);
  };
  draw(p, e);
  return {
    move: draw,
    up() {
      commitPixel(before, layerId, frameId);
      recentColor(color);
    },
  };
}

// ---------------------------------------------------------------- Dégradé (pixel art)
// Tramage ordonné (matrice de Bayer 4×4) : le dégradé n'utilise que les 2 couleurs, en motif régulier,
// comme le font les pixel artistes ; « Lisse » mélange vraiment les couleurs.
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const rgbaOf = (c) => (c === TRANSPARENT ? [0, 0, 0, 0] : hexToRgba(c));
/** Peint le dégradé de a à b dans les données d'image (dans la sélection, et sur les pixels déjà dessinés si demandé) */
export function paintGradient(img, a, b, c1, c2, opts = {}) {
  const w = img.width, h = img.height, D = img.data, A = rgbaOf(c1), B = rgbaOf(c2);
  const kind = opts.kind || 'linear', style = opts.style || 'dither', region = opts.region || null, keep = !!opts.keepAlpha, src = opts.src || null;
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1, L = Math.sqrt(L2);
  const steps = Math.max(2, opts.steps || 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (region && !region[i]) continue;
    if (keep && !(src ? src[i * 4 + 3] : D[i * 4 + 3])) continue;
    const px = x + 0.5 - a.x, py = y + 0.5 - a.y;
    let t = kind === 'radial' ? Math.sqrt(px * px + py * py) / L : (px * dx + py * dy) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    let col;
    if (style === 'dither') col = t > (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 ? B : A;
    else {
      if (style === 'steps') t = Math.round(t * (steps - 1)) / (steps - 1);
      col = [0, 1, 2, 3].map((k) => Math.round(A[k] + (B[k] - A[k]) * t));
    }
    const o = i * 4;
    if (keep) {
      // garde la transparence d'origine : on ne fait que recolorer
      D[o] = col[0]; D[o + 1] = col[1]; D[o + 2] = col[2];
    } else { D[o] = col[0]; D[o + 1] = col[1]; D[o + 2] = col[2]; D[o + 3] = col[3]; }
  }
  return img;
}
function gradientDown(p, e, ctx, before, layerId, frameId) {
  const a = { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 };
  const region = app.sel ? selToArray(app.sel) : null;
  const alt = e.button === 2;
  const c1 = alt ? app.color2 : app.color, c2 = alt ? app.color : app.color2;
  let moved = false;
  const draw = (q, ev) => {
    let bx = Math.floor(q.x) + 0.5, by = Math.floor(q.y) + 0.5;
    if (ev?.shiftKey) {
      // Maj : angles de 45°
      const ang = Math.round(Math.atan2(by - a.y, bx - a.x) / (Math.PI / 4)) * (Math.PI / 4), r = Math.hypot(bx - a.x, by - a.y);
      bx = a.x + Math.cos(ang) * r; by = a.y + Math.sin(ang) * r;
    }
    if (bx === a.x && by === a.y) return;
    moved = true;
    app.gradLine = { a, b: { x: bx, y: by } };
    const img = new ImageData(new Uint8ClampedArray(before.data), before.width, before.height);
    paintGradient(img, a, { x: bx, y: by }, c1, c2, { kind: app.gradKind, style: app.gradStyle, steps: app.gradSteps, region, keepAlpha: app.gradKeep, src: before.data });
    ctx.putImageData(img, 0, 0);
  };
  return {
    move: draw,
    up() {
      app.gradLine = null;
      if (moved) {
        commitPixel(before, layerId, frameId);
        recentColor(c1);
      }
      refreshUI();
    },
  };
}

// --- Sélection pixel
const inRect = (x, y, r) => r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
const floatRect = (f) => ({ x: f.x, y: f.y, w: f.canvas.width, h: f.canvas.height });
const floatSel = (f) => ({ ...floatRect(f), mask: f.mask || null });

// --- Masque de sélection : les sélections de forme libre (baguette magique) gardent un masque
// (canvas de la taille du rectangle, opaque = sélectionné)
function maskData(m) {
  if (!m._a) {
    const d = ctx2d(m).getImageData(0, 0, m.width, m.height).data, a = new Uint8Array(m.width * m.height);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3] > 127 ? 1 : 0;
    m._a = a;
  }
  return m._a;
}
/** Copie de la zone sélectionnée (les pixels hors du masque restent transparents) */
export function selCrop(src, s) {
  const c = makeCanvas(s.w, s.h), x = ctx2d(c);
  x.drawImage(src, -s.x, -s.y);
  if (s.mask) {
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(s.mask, 0, 0);
  }
  return c;
}
/** Efface la zone sélectionnée */
export function selClear(ctx, s) {
  if (!s.mask) return ctx.clearRect(s.x, s.y, s.w, s.h);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(s.mask, s.x, s.y);
  ctx.restore();
}
/** Sélection → tableau W×H (1 = sélectionné) */
export function selToArray(s) {
  const w = W(), h = H(), a = new Uint8Array(w * h);
  if (!s) return a;
  const md = s.mask ? maskData(s.mask) : null;
  for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) {
    const X = s.x + i, Y = s.y + j;
    if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
    if (!md || md[j * s.w + i]) a[Y * w + X] = 1;
  }
  return a;
}
/** Tableau W×H → sélection (rectangle englobant + masque si la forme n'est pas un rectangle plein) */
function selFromArray(a) {
  const w = W(), h = H();
  let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x]) {
    n++;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (!n) return null;
  const sw = x1 - x0 + 1, sh = y1 - y0 + 1, sel = { x: x0, y: y0, w: sw, h: sh };
  if (n === sw * sh) return sel;
  const m = makeCanvas(sw, sh), mc = ctx2d(m), img = mc.createImageData(sw, sh), d = new Uint32Array(img.data.buffer);
  for (let j = 0; j < sh; j++) for (let i = 0; i < sw; i++) if (a[(y0 + j) * w + x0 + i]) d[j * sw + i] = 0xffffffff;
  mc.putImageData(img, 0, 0);
  sel.mask = m;
  return sel;
}
/** Combine une nouvelle zone avec la sélection actuelle (Maj = ajouter, Alt/Ctrl = retirer) */
function combineSel(region, e) {
  if (e && (e.shiftKey || e.altKey || e.ctrlKey) && app.sel) {
    const prev = selToArray(app.sel);
    if (e.shiftKey) for (let i = 0; i < prev.length; i++) prev[i] |= region[i];
    else for (let i = 0; i < prev.length; i++) prev[i] = prev[i] && !region[i] ? 1 : 0;
    return selFromArray(prev);
  }
  return selFromArray(region);
}

function pixelSelectDown(x, y, e) {
  const mod = e && (e.shiftKey || e.altKey || e.ctrlKey);
  if (!mod && app.floating && inRect(x, y, floatRect(app.floating))) return dragFloating(x, y);
  // dans le cadre de la sélection = on la déplace, même en cliquant dans un petit trou
  // (une sélection à la baguette sur un dessin très détaillé en a plein)
  if (!mod && app.sel && !app.floating && inRect(x, y, app.sel)) {
    return selEditable() ? dragSelection(x, y) : null;
  }
  commitFloating();
  const sx = clamp(x, 0, W() - 1), sy = clamp(y, 0, H() - 1);
  const prev = mod ? app.sel : null;
  app.sel = { x: sx, y: sy, w: 1, h: 1 };
  let moved = false;
  return {
    move(q) {
      const ex = clamp(Math.floor(q.x), 0, W() - 1), ey = clamp(Math.floor(q.y), 0, H() - 1);
      if (ex !== sx || ey !== sy) moved = true;
      app.sel = { x: Math.min(sx, ex), y: Math.min(sy, ey), w: Math.abs(ex - sx) + 1, h: Math.abs(ey - sy) + 1 };
    },
    up() {
      if (!moved) app.sel = prev;
      else if (prev) {
        const r = selToArray(app.sel);
        app.sel = prev;
        app.sel = combineSel(r, e);
      }
      refreshUI();
    },
  };
}

// ---------------------------------------------------------------- Texte
// Pixel art : police pixel nette (le texte arrive « flottant », à placer) · Dessin : le texte devient une image, à déplacer/tourner
export const TEXT_FONTS = [['sans', 'Sans', 'system-ui, sans-serif'], ['serif', 'Serif', 'Georgia, serif'], ['mono', 'Machine à écrire', 'ui-monospace, Consolas, monospace'], ['round', 'Arrondie', '"Comic Sans MS", "Chalkboard SE", system-ui, sans-serif'], ['impact', 'Affiche', 'Impact, "Arial Black", sans-serif']];
let lastText = '';
async function textAt(p) {
  const pixel = app.mode === 'pixel';
  const r = await form('Ajouter du texte', [
    { name: 'text', label: 'Texte (\\n ou | pour aller à la ligne)', value: lastText || 'Bonjour !' },
    pixel
      ? { name: 'scale', label: 'Taille (×1 = 7 pixels de haut)', type: 'number', value: app.textScale || 1, min: 1, max: 16 }
      : { name: 'size', label: 'Taille (pixels)', type: 'number', value: app.textSize || 48, min: 6, max: 600 },
    ...(pixel ? [] : [{ name: 'font', label: 'Police', type: 'select', value: app.textFont || 'sans', options: TEXT_FONTS.map(([id, label]) => [id, label]) },
      { name: 'bold', label: 'Gras', type: 'checkbox', value: !!app.textBold }]),
  ], 'Ajouter');
  if (!r || !String(r.text || '').trim()) return;
  lastText = r.text;
  const text = String(r.text).replace(/\\n|\|/g, '\n');
  const color = app.color === TRANSPARENT ? '#000000' : app.color;
  if (pixel) {
    app.textScale = Math.max(1, Math.min(16, Math.round(r.scale || 1)));
    const m = measurePixelText(text, app.textScale), c = makeCanvas(m.w, m.h);
    drawPixelText(ctx2d(c), text, 0, 0, color, app.textScale);
    commitFloating();
    const ctx = celCtx(), before = ctx.getImageData(0, 0, W(), H()), x = Math.floor(p.x), y = Math.floor(p.y);
    app.floating = { canvas: c, x, y, before, layerId: curLayer().id, frameId: curFrame().id, mask: null, sel0: app.sel };
    app.sel = { x, y, w: c.width, h: c.height };
    setTool('pointer');
    toast('Texte ajouté : déplace-le avec le Pointeur, puis clique à côté pour le poser', 'ok');
  } else {
    app.textSize = Math.max(6, Math.min(600, r.size || 48));
    app.textFont = r.font;
    app.textBold = !!r.bold;
    const fam = (TEXT_FONTS.find((f) => f[0] === r.font) || TEXT_FONTS[0])[2];
    // rendu en haute définition, puis posé comme une image (déplaçable, redimensionnable, tournable)
    const k = 3, size = app.textSize, font = `${r.bold ? 'bold ' : ''}${size * k}px ${fam}`, lines = text.split('\n');
    const mc = makeCanvas(1, 1).getContext('2d');
    mc.font = font;
    const lh = size * 1.25 * k, w = Math.ceil(Math.max(...lines.map((l) => mc.measureText(l).width)) + size * 0.2 * k), h = Math.ceil(lh * lines.length);
    const c = makeCanvas(w, h), x = c.getContext('2d');
    x.font = font;
    x.fillStyle = color;
    x.textBaseline = 'top';
    lines.forEach((l, i) => x.fillText(l, size * 0.1 * k, i * lh + size * 0.1 * k));
    const cel = vcel(), before = structuredClone(cel.shapes), W2 = w / k, H2 = h / k;
    const s = { id: newId(), img: c.toDataURL('image/png'), iw: W2, ih: H2, pts: [[p.x, p.y], [p.x + W2, p.y], [p.x + W2, p.y + H2], [p.x, p.y + H2]].map(([a, b]) => [R2(a), R2(b)]) };
    cel.shapes.push(s);
    commitVector(before);
    app.vsel = new Set([s.id]);
    setTool('pointer');
    toast('Texte ajouté : déplace-le, agrandis-le ou tourne-le avec le Pointeur', 'ok');
  }
  requestRender();
  refreshUI();
}

// ---------------------------------------------------------------- Lasso : sélection à main levée
/** Le tracé du lasso, fermé automatiquement entre le dernier point et le premier */
function lassoTrace(p) {
  app.lasso = [[p.x, p.y]];
  return (q) => {
    const l = app.lasso, [lx, ly] = l[l.length - 1];
    // un point tous les quelques pixels d'écran suffit, et garde le tracé léger
    if (Math.hypot(q.x - lx, q.y - ly) * app.zoom >= 2) l.push([q.x, q.y]);
  };
}
/** Pixels à l'intérieur du tracé (règle pair-impair, comme un remplissage de forme) → tableau W×H */
function lassoRegion(pts) {
  const w = W(), h = H(), a = new Uint8Array(w * h), n = pts.length;
  for (let y = 0; y < h; y++) {
    const cy = y + 0.5, xs = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > cy) !== (yj > cy)) xs.push(xi + ((cy - yi) / (yj - yi)) * (xj - xi));
    }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = x0; x <= x1; x++) a[y * w + x] = 1;
    }
  }
  return a;
}
function pixelLassoDown(p, e) {
  const x = Math.floor(p.x), y = Math.floor(p.y), mod = e && (e.shiftKey || e.altKey || e.ctrlKey);
  // dans la sélection : on la déplace, comme avec l'outil Sélection
  if (!mod && app.floating && inRect(x, y, floatRect(app.floating))) return dragFloating(x, y);
  if (!mod && app.sel && !app.floating && inRect(x, y, app.sel)) {
    return selEditable() ? dragSelection(x, y) : null;
  }
  commitFloating();
  const add = lassoTrace(p);
  return {
    move: add,
    up() {
      const pts = app.lasso;
      app.lasso = null;
      if (pts.length < 3) {
        if (!mod) app.sel = null;
      } else app.sel = combineSel(lassoRegion(pts), e) || (mod ? app.sel : null);
      refreshUI();
    },
  };
}
/** Point dans un polygone (règle pair-impair) */
function inPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > py) !== (yj > py) && px < xi + ((py - yi) / (yj - yi)) * (xj - xi)) inside = !inside;
  }
  return inside;
}
function vectorLassoDown(p, e) {
  const cel = vcel();
  // sur un trait déjà sélectionné : on déplace la sélection
  const h = topHit(cel.shapes, p.x, p.y, 5 / app.zoom);
  if (h && app.vsel.has(h.id) && !e.shiftKey && !e.altKey) return vectorSelectDown(p, e);
  const add = lassoTrace(p);
  return {
    move: add,
    up() {
      const pts = app.lasso;
      app.lasso = null;
      if (!e.shiftKey && !e.altKey) app.vsel.clear();
      if (pts.length >= 3) {
        // un trait est pris quand la plupart de ses points sont dans le lasso
        for (const s of cel.shapes) {
          const q = s.pts.length ? s.pts : [];
          const inside = q.filter(([u, v]) => inPoly(u, v, pts)).length;
          if (q.length && inside / q.length >= 0.6) e.altKey ? app.vsel.delete(s.id) : app.vsel.add(s.id);
        }
      } else if (h) app.vsel.add(h.id);
      refreshUI();
    },
  };
}

/** Déplacer la sélection : elle n'est soulevée qu'au premier vrai mouvement (un simple clic ne change rien) */
function dragSelection(x, y) {
  let d = null;
  return {
    move(q) {
      if (!d) {
        if (Math.floor(q.x) === x && Math.floor(q.y) === y) return;
        lift();
        d = dragFloating(x, y);
      }
      d.move(q);
    },
    up: () => refreshUI(),
  };
}
function dragFloating(x, y) {
  const f = app.floating;
  const ox = x - f.x, oy = y - f.y;
  return {
    move(q) {
      // la sélection a été posée entre-temps (Entrée, changement d'outil…) : le cadre ne part plus tout seul
      if (app.floating !== f) return;
      f.x = Math.floor(q.x) - ox;
      f.y = Math.floor(q.y) - oy;
      app.sel = floatSel(f);
    },
  };
}

function lift() {
  const s = app.sel;
  liftPixels(s);
  app.floating.sel0 = s; // le cadre d'avant, pour Ctrl+Z
}
function liftPixels(s) {
  if (multiOn()) {
    const d = app.doc, fr = curFrame(), comp = makeCanvas(s.w, s.h), cx = ctx2d(comp), parts = [];
    for (const l of multiLayers()) {
      if (!d.cels.has(d.key(l.id, fr.id))) continue;
      const ctx = celCtx(l.id, fr.id);
      const before = ctx.getImageData(0, 0, W(), H());
      const c = selCrop(ctx.canvas, s);
      selClear(ctx, s);
      parts.push({ layerId: l.id, canvas: c, before });
      cx.globalAlpha = l.opacity;
      cx.drawImage(c, 0, 0);
    }
    app.floating = { canvas: comp, x: s.x, y: s.y, before: null, parts, layerId: curLayer().id, frameId: fr.id, mask: s.mask || null };
    trimFloating();
    return;
  }
  const ctx = celCtx();
  const before = ctx.getImageData(0, 0, W(), H());
  const c = selCrop(ctx.canvas, s);
  selClear(ctx, s);
  app.floating = { canvas: c, x: s.x, y: s.y, before, layerId: curLayer().id, frameId: curFrame().id, mask: s.mask || null };
  trimFloating();
}

/** Rectangle des pixels visibles d'un canvas (null s'il est vide) */
function opaqueBox(c) {
  const w = c.width, h = c.height, d = new Uint32Array(ctx2d(c).getImageData(0, 0, w, h).data.buffer);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) if (d[r + x] >>> 24) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
const cropCanvas = (c, b) => {
  const n = makeCanvas(b.w, b.h);
  ctx2d(n).drawImage(c, -b.x, -b.y);
  return n;
};

/**
 * La sélection soulevée se resserre autour de ce qui est vraiment dessiné : les pointillés collent à l'objet
 * au lieu d'entourer tout le rectangle tiré (le vide autour ne servait à rien, il ne recouvre rien en se posant).
 */
function trimFloating() {
  const f = app.floating;
  if (!f) return;
  const b = opaqueBox(f.canvas);
  if (!b || (b.x === 0 && b.y === 0 && b.w === f.canvas.width && b.h === f.canvas.height)) return;
  f.canvas = cropCanvas(f.canvas, b);
  if (f.mask) f.mask = cropCanvas(f.mask, b);
  for (const p of f.parts || []) p.canvas = cropCanvas(p.canvas, b);
  f.x += b.x;
  f.y += b.y;
  app.sel = floatSel(f);
}

/** Historique d'une sélection posée ou supprimée : tout ce qu'elle a touché s'annule en une fois */
function recordFloating(f, sels) {
  const exists = (p) => app.doc.layers.some((l) => l.id === p.layerId);
  if (f.parts) commitMulti(f.parts.filter(exists), f.frameId, sels);
  // envoyée sur un autre calque : le trou laissé sur le calque de départ s'annule en même temps
  else if (f.left?.length) commitMulti([...f.left, { layerId: f.layerId, before: f.before }].filter(exists), f.frameId, sels);
  else commitPixel(f.before, f.layerId, f.frameId, sels);
}

/**
 * Posé par-dessus un autre dessin, l'objet peut avoir des trous où l'on voit ce dessin : ces pixels-là ne sont pas à lui.
 * On les retire de la sélection, sinon ils partiraient avec l'objet au prochain déplacement.
 */
function withoutOthers(ns, f, cels) {
  const w = ns.w, obj = new Uint8Array(w * ns.h), oth = new Uint8Array(w * ns.h);
  const read = (c, x, y) => new Uint32Array(ctx2d(c).getImageData(x, y, w, ns.h).data.buffer);
  cels.forEach((cel, k) => {
    const o = read(f.parts ? f.parts[k].canvas : f.canvas, ns.x - f.x, ns.y - f.y), c = read(cel, ns.x, ns.y);
    for (let i = 0; i < o.length; i++) {
      if (o[i] >>> 24) obj[i] = 1;
      else if (c[i] >>> 24) oth[i] = 1;
    }
  });
  if (!oth.some((v, i) => v && !obj[i])) return ns;
  const a = selToArray(ns);
  for (let j = 0; j < ns.h; j++) for (let i = 0; i < w; i++) if (oth[j * w + i] && !obj[j * w + i]) a[(ns.y + j) * W() + ns.x + i] = 0;
  return selFromArray(a) || ns;
}

export function commitFloating() {
  const f = app.floating;
  if (!f) return;
  app.floating = null;
  if (!app.doc.frames.some((fr) => fr.id === f.frameId)) return;
  // « derrière le reste du calque » : les pixels posés ne remplissent que le vide
  const put = (ctx, c) => {
    ctx.save();
    if (f.behind) ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(c, f.x, f.y);
    ctx.restore();
  };
  const exists = (id) => app.doc.layers.some((l) => l.id === id);
  if (f.parts) {
    f.parts = f.parts.filter((p) => exists(p.layerId));
    for (const p of f.parts) put(celCtx(p.layerId, f.frameId), p.canvas);
  } else {
    if (!exists(f.layerId)) return;
    put(celCtx(f.layerId, f.frameId), f.canvas);
  }
  const r = floatRect(f);
  const x0 = clamp(r.x, 0, W()), y0 = clamp(r.y, 0, H());
  const x1 = clamp(r.x + r.w, 0, W()), y1 = clamp(r.y + r.h, 0, H());
  const ns = x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  if (ns && f.mask) {
    const m = makeCanvas(ns.w, ns.h);
    ctx2d(m).drawImage(f.mask, r.x - x0, r.y - y0);
    ns.mask = m;
  }
  const cels = (f.parts || [f]).map((p) => app.doc.getCel(p.layerId, f.frameId));
  app.sel = ns && !f.behind ? withoutOthers(ns, f, cels) : ns;
  recordFloating(f, [f.sel0 || null, app.sel]);
  requestRender();
}
hooks.commitPending = commitFloating;

export function viewExtra() {
  const f = app.floating;
  if (!f || f.frameId !== curFrame()?.id) return null;
  // derrière : on ne montre que les pixels qui tombent dans le vide du calque
  const show = (ctx, c, layerId) => {
    if (!f.behind) return ctx.drawImage(c, f.x, f.y);
    const t = cloneCanvas(c), tx = ctx2d(t), cel = app.doc.cels.get(app.doc.key(layerId, f.frameId));
    if (cel) {
      tx.globalCompositeOperation = 'destination-out';
      tx.drawImage(cel, -f.x, -f.y);
    }
    ctx.drawImage(t, f.x, f.y);
  };
  if (f.parts) {
    const by = new Map(f.parts.map((p) => [p.layerId, p]));
    return { layers: by, draw: (ctx, layerId) => by.has(layerId) && show(ctx, by.get(layerId).canvas, layerId) };
  }
  return { layerId: f.layerId, draw: (ctx) => show(ctx, f.canvas, f.layerId) };
}

// ================================================================ Ordre (premier plan / arrière-plan)
/** Ce que le menu « Ordre » peut faire avec la sélection actuelle */
export function orderInfo() {
  const d = app.doc;
  if (app.mode !== 'pixel') {
    const shapes = d.cels.get(d.key(curLayer().id, curFrame().id))?.shapes || [];
    const idx = shapes.map((s, i) => (app.vsel.has(s.id) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return null;
    const n = shapes.length, k = idx.length;
    return { front: idx[0] < n - k, back: idx[k - 1] >= k };
  }
  if (!app.floating && !app.sel) return null;
  const li = app.layerIndex, multi = multiOn();
  const free = (i) => i >= 0 && i < d.layers.length && !d.layers[i].locked;
  return { behind: !!app.floating?.behind, multi, up: !multi && free(li + 1), down: !multi && free(li - 1) };
}

/**
 * Change l'ordre de la sélection.
 * Dessin : 'front' (premier plan), 'forward' (avancer), 'backward' (reculer), 'back' (arrière-plan).
 * Pixel : 'front' / 'back' = devant / derrière le reste du calque, 'up' / 'down' = sur le calque voisin.
 */
export function arrange(how) {
  if (app.mode !== 'pixel') return arrangeShapes(how);
  if (!app.floating) {
    if (!app.sel || !selEditable()) return false;
    lift();
  }
  const f = app.floating;
  if (how === 'front' || how === 'back') f.behind = how === 'back';
  else {
    if (f.parts) return false;
    const d = app.doc, i = app.layerIndex + (how === 'up' ? 1 : -1), L = d.layers[i];
    if (!L || L.locked) return false;
    // le calque quitté garde son trou (annulable avec le reste) ; si on y revient, on reprend son état d'origine
    f.left ||= [];
    const back = f.left.findIndex((p) => p.layerId === L.id);
    f.left.push({ layerId: f.layerId, before: f.before });
    if (back >= 0) {
      f.before = f.left[back].before;
      f.left.splice(back, 1);
    } else f.before = celCtx(L.id, f.frameId).getImageData(0, 0, W(), H());
    f.layerId = L.id;
    // on change de calque sans poser la sélection
    app.layerIndex = i;
  }
  requestRender();
  refreshUI();
  return true;
}

function arrangeShapes(how) {
  if (!editable() || !app.vsel.size) return false;
  const cel = vcel(), before = structuredClone(cel.shapes), sh = cel.shapes;
  const isSel = (s) => app.vsel.has(s.id);
  if (how === 'front') cel.shapes = [...sh.filter((s) => !isSel(s)), ...sh.filter(isSel)];
  else if (how === 'back') cel.shapes = [...sh.filter(isSel), ...sh.filter((s) => !isSel(s))];
  else if (how === 'forward') {
    // chaque trait sélectionné passe devant le trait non sélectionné qui le suit
    for (let i = sh.length - 2; i >= 0; i--) if (isSel(sh[i]) && !isSel(sh[i + 1])) [sh[i], sh[i + 1]] = [sh[i + 1], sh[i]];
  } else if (how === 'backward') {
    for (let i = 1; i < sh.length; i++) if (isSel(sh[i]) && !isSel(sh[i - 1])) [sh[i], sh[i - 1]] = [sh[i - 1], sh[i]];
  }
  if (JSON.stringify(before.map((s) => s.id)) === JSON.stringify(cel.shapes.map((s) => s.id))) return false;
  commitVector(before);
  requestRender();
  return true;
}

// ================================================================ Baguette magique
// 3 façons de choisir :
//  - « Couleur » : les pixels de la même couleur (à la tolérance près)
//  - « Partie »  : suit les dégradés et l'ombrage, s'arrête aux contours (un t-shirt avec ses ombres)
//  - « Objet »   : repère le fond (transparent ou couleurs du bord) et prend tout l'objet cliqué
function srgbLin(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
/**
 * Analyse de l'image pour la baguette : couleurs en OKLab (les écarts suivent ce que l'œil perçoit),
 * teinte indépendante de la luminosité (une ombre = la même teinte en plus sombre) et texture
 * (zone unie comme un vêtement, ou mélange irrégulier comme de l'herbe).
 */
export function wandAnalyse(data, w, h, K = {}) {
  const n = w * h, k1 = K.k1 ?? 0.5, k2 = K.k2 ?? 0.15;
  const HH = new Float32Array(n), CC = new Float32Array(n), L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), NA = new Float32Array(n), NB = new Float32Array(n), op = new Uint8Array(n);
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = srgbLin(i);
  for (let i = 0; i < n; i++) {
    const r = lut[data[i * 4]], g = lut[data[i * 4 + 1]], b = lut[data[i * 4 + 2]];
    op[i] = data[i * 4 + 3] >= 128 ? 1 : 0;
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    L[i] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    A[i] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    B[i] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    // assombrir une couleur multiplie L, a et b par le même facteur : a/L et b/L donnent la « teinte pure »
    const ll = Math.max(L[i], 0.12);
    NA[i] = A[i] / ll;
    NB[i] = B[i] / ll;
    HH[i] = Math.atan2(B[i], A[i]);
    CC[i] = Math.hypot(A[i], B[i]);
  }
  const raw = (i, j) => Math.hypot(L[i] - L[j], A[i] - A[j], B[i] - B[j]);
  /** écart « artiste » : la teinte compte beaucoup, la luminosité un peu (l'ombrage reste dans la même partie) */
  const dist = (i, j) => {
    if (op[i] !== op[j]) return 9;
    if (!op[i]) return 0;
    const lm = Math.min(1, (L[i] + L[j]) * 0.9);
    // luminosité en rapport : une ombre ≈ ×0,8, un contour ≈ ×0,5 ou moins
    const lr = Math.log(Math.max(L[i], 0.05) / Math.max(L[j], 0.05));
    let ch = Math.hypot(NA[i] - NA[j], NB[i] - NB[j]) * k1 * lm;
    // ombrage avec décalage de teinte (jaune → orange → rouge, comme une flamme) : plus sombre ET teinte voisine
    if (Math.abs(lr) > 0.08 && Math.abs(lr) < (K.hueStep ?? 0.35) && CC[i] > 0.04 && CC[j] > 0.04) {
      let dh = Math.abs(HH[i] - HH[j]);
      if (dh > Math.PI) dh = 2 * Math.PI - dh;
      if (dh < 0.75) ch *= 0.4;
    }
    return Math.hypot(ch, lr * k2);
  };
  // texture : dans une fenêtre 5×5, part des paires de pixels voisins qui diffèrent.
  // Herbe, gravier ≈ 0,7 ; aplat ≈ 0 ; bord ou contour fin ≈ 0,1–0,3
  const R = K.r ?? 2, differ = (i, j) => op[i] !== op[j] || (op[i] && raw(i, j) > 0.02);
  const iw = w + 1, SD = new Float64Array(iw * (h + 1)), SC = new Float64Array(iw * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let dcount = 0, pairs = 0;
    if (x + 1 < w) { pairs++; if (differ(i, i + 1)) dcount++; }
    if (y + 1 < h) { pairs++; if (differ(i, i + w)) dcount++; }
    const k = (y + 1) * iw + x + 1;
    SD[k] = dcount + SD[k - 1] + SD[k - iw] - SD[k - iw - 1];
    SC[k] = pairs + SC[k - 1] + SC[k - iw] - SC[k - iw - 1];
  }
  const box = (S, x0, y0, x1, y1) => S[y1 * iw + x1] - S[y0 * iw + x1] - S[y1 * iw + x0] + S[y0 * iw + x0];
  const tex = new Float32Array(n), mL = new Float32Array(n), mA = new Float32Array(n), mB = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    // les paires qui sortent de la fenêtre (dernière ligne/colonne) comptent un peu : sans importance
    const x0 = Math.max(0, x - R), y0 = Math.max(0, y - R), x1 = Math.min(w, x + R), y1 = Math.min(h, y + R);
    const c = box(SC, x0, y0, x1, y1);
    tex[i] = c ? box(SD, x0, y0, x1, y1) / c : 0;
    // couleur moyenne des voisins proches (on ignore les contours : trop différents)
    let sl = 0, sa = 0, sb = 0, sc = 0;
    if (op[i]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const j = Y * w + X;
      if (!op[j] || raw(i, j) > 0.15) continue;
      sl += L[j]; sa += A[j]; sb += B[j]; sc++;
    }
    if (sc) { mL[i] = sl / sc; mA[i] = sa / sc; mB[i] = sb / sc; }
  }
  const TT = K.tt ?? 0.5;
  const textured = (i) => tex[i] >= TT;
  // pour deux pixels « texturés », on compare la couleur moyenne autour d'eux (l'herbe reste de l'herbe)
  const meanDist = (i, j) => Math.hypot((mL[i] - mL[j]) * 0.6, mA[i] - mA[j], mB[i] - mB[j]);
  return { op, dist, raw, tex, textured, meanDist, L, A, B, mL, mA, mB, HH, CC };
}
/** Remplissage par diffusion : ok(de, vers) dit si on passe d'un pixel à son voisin */
function grow(w, h, seeds, ok, diag = false, out = new Uint8Array(w * h)) {
  const st = [];
  for (const i of seeds) if (!out[i]) { out[i] = 1; st.push(i); }
  const N = Array.isArray(diag) ? diag : diag ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (st.length) {
    const i = st.pop(), x = i % w, y = (i - x) / w;
    for (const [dx, dy] of N) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (out[j] || !ok(i, j)) continue;
      out[j] = 1;
      st.push(j);
    }
  }
  return out;
}
let lastWandHint = '';
export const wandHint = () => lastWandHint;
/** Sélection depuis l'extérieur (Claude) : tableau W×H, mode 'replace' | 'add' | 'subtract' */
export function setSelectionArray(arr, mode = 'replace') {
  commitFloating();
  app.sel = combineSel(arr, { shiftKey: mode === 'add', altKey: mode === 'subtract' });
  refreshUI();
  requestRender();
  return app.sel;
}
export function wandRegion(x, y, opts = app, K = {}) {
  const w = W(), h = H(), n = w * h, seed = y * w + x;
  lastWandHint = '';
  const src = opts.wandAll || (opts.allLayers && opts.mode === 'pixel') ? compositeFrame(app.doc, app.frameIndex, 1) : celCtx().canvas;
  const data = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const t = clamp(opts.wandTol, 0, 100);
  if (opts.wandMode === 'color') {
    const tol = Math.round(t * 2.55), s0 = seed * 4;
    const near = (j) => {
      const a = data[s0 + 3], b = data[j * 4 + 3];
      if (a === 0 && b === 0) return true; // deux pixels transparents
      return Math.abs(data[j * 4] - data[s0]) <= tol && Math.abs(data[j * 4 + 1] - data[s0 + 1]) <= tol &&
        Math.abs(data[j * 4 + 2] - data[s0 + 2]) <= tol && Math.abs(b - a) <= tol;
    };
    if (!opts.wandContig) {
      const out = new Uint8Array(n);
      for (let j = 0; j < n; j++) if (near(j)) out[j] = 1;
      return out;
    }
    return grow(w, h, [seed], (_, j) => near(j));
  }
  const { op, dist, raw, textured, meanDist, L, A, B, mL, mA, mB, HH, CC } = wandAnalyse(data, w, h, K);
  const thr = 0.015 + (t / 100) * (K.span ?? 0.2);
  // passage d'un pixel à son voisin : même nature (aplat / texture) et couleur proche
  const step = (i, j) => {
    const ti = textured(i), tj = textured(j);
    if (ti !== tj) return false;
    if (ti) return op[i] === op[j] && meanDist(i, j) <= thr * 0.6 && dist(i, j) <= thr * 4;
    return dist(i, j) <= thr;
  };
  const seedTex = textured(seed);
  // pas trop loin de la couleur de départ (évite de « fuir » le long d'un long dégradé)
  const near = (j) => (seedTex ? meanDist(seed, j) <= thr * 2 || dist(seed, j) <= thr * 3.5 : dist(seed, j) <= thr * 3.5);
  // depuis un aplat, on accepte la « frange » texturée (les pixels du bord, entourés d'autre chose)
  // mais on ne continue jamais de texture en texture : on ne part pas dans l'herbe
  // un objet « agité » (flamme, feuillage multicolore) : on suit aussi les rampes de couleur pixel à pixel
  const partOk = seedTex
    ? (i, j) => (step(i, j) || (op[i] && op[j] && textured(j) && dist(i, j) <= thr)) && near(j)
    : (i, j) => op[i] === op[j] && dist(i, j) <= thr && near(j) && !(textured(i) && textured(j));
  // Le fond : on découpe l'image en zones (aplats de couleur quasi identique, et zones texturées
  // regroupées par couleur moyenne). Une zone fait partie du fond si elle touche au moins 2 bords
  // de l'image (ciel, collines, herbe…) ou une grande partie du bord. Un perso coupé par un seul
  // bord reste un objet.
  const bg = new Uint8Array(n), lab = new Int32Array(n).fill(-1);
  const flatEq = (i, j) => !textured(i) && !textured(j) && op[i] && op[j] && raw(i, j) <= 0.008;
  const texEq = (i, j) => textured(i) && textured(j) && op[i] && op[j] && meanDist(i, j) <= thr * 0.6;
  const perim = 2 * (w + h), small = [], comps = [];
  // découpage en zones : un seul parcours de l'image (chaque pixel est visité une fois)
  const TX = new Uint8Array(n);
  for (let i = 0; i < n; i++) TX[i] = op[i] && textured(i) ? 1 : 0;
  const N4 = [1, -1, w, -w], stack = [];
  for (let i0 = 0; i0 < n; i0++) {
    if (lab[i0] >= 0) continue;
    const tx = TX[i0] === 1, o0 = op[i0];
    const same = !o0 ? (_, j) => !op[j] : tx ? texEq : flatEq;
    const c = { id: comps.length, mem: [], sides: 0, contact: 0, op: o0, tx, l: 0, a: 0, b: 0, x0: w, x1: -1, y0: h, y1: -1 };
    lab[i0] = c.id;
    stack.push(i0);
    while (stack.length) {
      const j = stack.pop(), x = j % w, y = (j - x) / w;
      c.mem.push(j);
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      if (tx) { c.l += mL[j]; c.a += mA[j]; c.b += mB[j]; } else { c.l += L[j]; c.a += A[j]; c.b += B[j]; }
      if (x === 0) { c.sides |= 1; c.contact++; }
      if (x === w - 1) { c.sides |= 2; c.contact++; }
      if (y === 0) { c.sides |= 4; c.contact++; }
      if (y === h - 1) { c.sides |= 8; c.contact++; }
      for (let k = 0; k < 4; k++) {
        if ((k === 0 && x === w - 1) || (k === 1 && x === 0) || (k === 2 && y === h - 1) || (k === 3 && y === 0)) continue;
        const q = j + N4[k];
        if (lab[q] >= 0 || !same(j, q)) continue;
        lab[q] = c.id;
        stack.push(q);
      }
    }
    c.l /= c.mem.length; c.a /= c.mem.length; c.b /= c.mem.length;
    comps.push(c);
  }
  // Les zones du bord de même nature et de même couleur forment une « couche » (une bande de ciel
  // coupée en deux par le perso reste une seule bande) : on additionne leurs bords
  // Les zones de même couleur (aplats) ou de même texture forment une « couche » : une bande de ciel
  // coupée en morceaux par des objets reste une seule bande. On additionne bords, taille et étendue.
  const C32 = new Uint32Array(data.buffer, data.byteOffset, n);
  const opq = comps.filter((c) => c.op), par = new Map(opq.map((c) => [c.id, c.id]));
  const find = (k) => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
  const byCol = new Map();
  for (const c of opq) if (!c.tx && c.mem.length >= 16) { const k = C32[c.mem[0]], o = byCol.get(k); if (o == null) byCol.set(k, c.id); else par.set(find(c.id), find(o)); }
  const texs = opq.filter((c) => c.tx && c.mem.length >= 16).slice(0, 800);
  for (let u = 0; u < texs.length; u++) for (let v = u + 1; v < texs.length; v++) {
    const c1 = texs[u], c2 = texs[v];
    if (Math.hypot((c1.l - c2.l) * 0.6, c1.a - c2.a, c1.b - c2.b) <= thr * 0.6) par.set(find(c1.id), find(c2.id));
  }
  // « Matière » : deux morceaux voisins faits de la même palette (les pierres d'un sol, un tramage)
  // sont la même matière ; un petit aplat dont la couleur fait partie de la texture voisine aussi.
  if (!K.noMat) {
    const pal = new Map();
    const palOf = (c) => { let P = pal.get(c.id); if (!P) { P = new Set(); for (const j of c.mem) { P.add(C32[j]); if (P.size > 12) break; } pal.set(c.id, P); } return P; };
    const seen = new Set();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      for (const j of [x + 1 < w ? i + 1 : -1, y + 1 < h ? i + w : -1]) {
        if (j < 0 || lab[i] === lab[j]) continue;
        const a = comps[lab[i]], b = comps[lab[j]];
        if (!a.op || !b.op || a.id === lab[seed] || b.id === lab[seed]) continue;
        const key = Math.min(a.id, b.id) * comps.length + Math.max(a.id, b.id);
        if (seen.has(key)) continue;
        seen.add(key);
        let same = false;
        if (a.tx && b.tx) {
          const A2 = palOf(a), B2 = palOf(b);
          let k = 0;
          for (const c of A2) if (B2.has(c)) k++;
          same = k >= 2 && k / Math.min(A2.size, B2.size) >= 0.5; // au moins 2 couleurs en commun
        } else if (a.tx !== b.tx) {
          const f = a.tx ? b : a, t = a.tx ? a : b;
          same = f.mem.length <= 12 && palOf(t).has(C32[f.mem[0]]);
        }
        if (same) par.set(find(a.id), find(b.id));
      }
    }
  }
  const cls = new Map();
  for (const c of opq) {
    const r = find(c.id), k = cls.get(r) || { sides: 0, contact: 0, size: 0, x0: w, x1: -1, y0: h, y1: -1 };
    k.sides |= c.sides; k.contact += c.contact; k.size += c.mem.length;
    k.x0 = Math.min(k.x0, c.x0); k.x1 = Math.max(k.x1, c.x1); k.y0 = Math.min(k.y0, c.y0); k.y1 = Math.max(k.y1, c.y1);
    cls.set(r, k);
  }
  const nb = (m) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);
  // une couche est du décor si elle touche 2 bords, une grande partie du bord, ou si c'est une grande
  // bande (horizon, sol, bande de ciel) qui touche un bord et s'étend sur la plupart de l'image
  // (deux bords voisins ne suffisent pas : un objet posé dans un coin touche aussi deux bords)
  const opp = (m) => (m & 3) === 3 || (m & 12) === 12;
  const bgClass = (k) => opp(k.sides) || nb(k.sides) >= 3 || k.contact >= perim * 0.15 ||
    (k.sides && k.size >= n * 0.05 && (k.x1 - k.x0 + 1 >= w * 0.6 || k.y1 - k.y0 + 1 >= h * 0.6));
  const bgEdge = opq.filter((c) => bgClass(cls.get(find(c.id))));
  const bgSet = new Set(bgEdge.map((c) => c.id));
  // une zone enfermée (entre deux nuages…) de la même couleur qu'une couche du fond est aussi du fond
  // la palette du fond : couleurs exactes des zones de fond du bord, et leur nature (aplat / texture)
  const palF = new Set(), palT = new Set();
  // (les aplats : seulement les vrais grands aplats du décor, pas les miettes rattachées à une texture)
  for (const e of bgEdge) if (e.tx || e.mem.length >= 16) for (const j of e.mem) (e.tx ? palT : palF).add(C32[j]);
  const palShare = (mem, tx) => { const P = tx ? palT : palF; let k = 0; for (const j of mem) if (P.has(C32[j])) k++; return k / mem.length; };
  const likeBg = (c) => bgEdge.some((e) => e.tx === c.tx && (e.tx || e.mem.length >= 16) && Math.hypot((c.l - e.l) * (c.tx ? 0.6 : 1), c.a - e.a, c.b - e.b) <= (c.tx ? thr * 0.6 : 0.008));
  // motif répété du décor : une même couleur en beaucoup de petits morceaux étalés sur l'image
  // (étoiles, joints, rainures, fleurs) ; on ne touche pas aux morceaux collés à la zone cliquée
  if (!K.noRepeat) {
    const groups = new Map();
    for (const c of opq) { if (bgSet.has(c.id)) continue; const k = C32[c.mem[0]] * 2 + (c.tx ? 1 : 0); (groups.get(k) || groups.set(k, []).get(k)).push(c); }
    const seedC = lab[seed], nearSeed = new Set();
    for (const j of comps[seedC].mem) { const x = j % w, y = (j - x) / w; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) nearSeed.add(lab[Y * w + X]); } }
    for (const g of groups.values()) {
      if (g.length < 4 || g.some((c) => c.id === seedC)) continue;
      let x0 = w, x1 = 0, y0 = h, y1 = 0, big = 0;
      for (const c of g) { x0 = Math.min(x0, c.x0); x1 = Math.max(x1, c.x1); y0 = Math.min(y0, c.y0); y1 = Math.max(y1, c.y1); if (c.mem.length > n * 0.03) big++; }
      if (big || (x1 - x0 + 1 < w * 0.5 && y1 - y0 + 1 < h * 0.5)) continue;
      // les morceaux doivent être vraiment séparés (étoiles, briques) : ceux d'un contour se touchent
      const gid = new Map(g.map((c, k) => [c.id, k])), gp = g.map((_, k) => k);
      const gf = (k) => { while (gp[k] !== k) k = gp[k] = gp[gp[k]]; return k; };
      for (const c of g) for (const j of c.mem) { const x = j % w, y = (j - x) / w; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const o = gid.get(lab[Y * w + X]); if (o != null) gp[gf(o)] = gf(gid.get(c.id)); } }
      if (new Set(g.map((_, k) => gf(k))).size < 4) continue;
      for (const c of g) {
        if (nearSeed.has(c.id)) {
          // collé à la zone cliquée : on l'épargne seulement s'il est surtout entouré par l'objet
          let tot = 0, dec = 0;
          for (const j of c.mem) { const x = j % w, y = (j - x) / w; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = lab[Y * w + X]; if (q === c.id) continue; tot++; if (bgSet.has(q) || !op[Y * w + X]) dec++; } }
          if (!tot || dec / tot < 0.6) continue;
        }
        bgSet.add(c.id);
        if (K.why) K.why[c.id] = 'motif répété';
      }
    }
  }
  const palAny = (mem) => { let k = 0; for (const j of mem) if (palF.has(C32[j]) || palT.has(C32[j])) k++; return k / mem.length; };
  for (const c of comps) {
    // un petit morceau (pixel d'un tramage, d'un dégradé) fait exactement des couleurs du décor : décor
    if (c.op && !bgSet.has(c.id) && c.mem.length <= 12 && c.id !== lab[seed] && palAny(c.mem) >= 0.9) { for (const j of c.mem) bg[j] = 1; if (K.why) K.why[c.id] = 'petit morceau couleur décor'; continue; }
    // une zone enfermée faite des couleurs du décor, de même nature (une brique du mur, un bout de ciel…) : décor
    const isBg = !c.op || bgSet.has(c.id) || (!c.sides && (likeBg(c) || ((!c.tx || c.mem.length >= 8) && palShare(c.mem, c.tx) >= 0.9)));
    if (isBg) { for (const j of c.mem) bg[j] = 1; if (K.why) K.why[c.id] = !c.op ? 'transparent' : bgSet.has(c.id) ? 'couche du fond' : 'enfermé couleur décor'; }
    else small.push(c.mem);
  }
  // les petits morceaux (pixels de transition d'un dégradé, d'un tramage…) entourés surtout de fond
  // de couleur proche rejoignent le fond : sinon ils formeraient un « filet » qui relie tout au perso
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const mem of small) {
      if (mem.length > 12 || bg[mem[0]]) continue;
      // une couleur qui n'existe pas dans le décor (le bord rouge d'une flamme) n'est jamais du décor
      if (palShare(mem, false) + palShare(mem, true) < 0.5) continue;
      let tot = 0, sim = 0;
      for (const i of mem) {
        const x = i % w, y = (i - x) / w;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X;
          if (lab[j] === lab[i]) continue;
          tot++;
          if (bg[j] && op[j] && (dist(i, j) <= thr * 1.5 || meanDist(i, j) <= thr)) sim++; // jamais le transparent
        }
      }
      if (tot && sim / tot >= 0.5) { for (const i of mem) bg[i] = 1; changed = true; if (K.why) K.why[lab[mem[0]]] = 'absorbé'; }
    }
    if (!changed) break;
  }
  if (K.dbg) Object.assign(K.dbg, { bg: bg.slice(), obj: bg.map((v) => 1 - v), lab, comps, bgSet, seedBg: bg[seed] });
  if (opts.wandMode === 'part') {
    // on ne déborde pas sur le fond (sauf si on a cliqué le fond lui-même)
    const part = bg[seed] ? grow(w, h, [seed], partOk) : grow(w, h, [seed], (i, j) => !bg[j] && partOk(i, j));
    return fillHoles(K.rim ? addRims(part) : part);
  }
  // Fine bordure plus sombre de la même teinte (le bord rouge d'une flamme) : elle fait partie de la zone.
  // Un bloc épais (des cheveux bruns au-dessus de la peau) reste une autre partie ; un contour très sombre aussi.
  function addRims(sel) {
    for (let pass = 0; pass < 2; pass++) {
      // couleur moyenne de la sélection
      let sl = 0, sh = 0, scc = 0, sn = 0;
      for (let i = 0; i < n; i++) if (sel[i] && op[i]) { sl += L[i]; sh += HH[i]; scc += CC[i]; sn++; }
      if (!sn) return sel;
      const contact = new Map();
      for (let i = 0; i < n; i++) {
        if (!sel[i]) continue;
        const x = i % w, y = (i - x) / w;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X;
          if (sel[j] || !op[j] || bg[j]) continue;
          contact.set(lab[j], (contact.get(lab[j]) || 0) + 1);
        }
      }
      let added = 0;
      for (const [id, k] of contact) {
        const c = comps[id], j = c.mem[0];
        if (c.mem.length > 1.8 * k + 2) continue; // trop épais : une autre partie
        // même famille de teinte, plus sombre, mais pas un contour presque noir ou terne
        let best = 9;
        for (const q of c.mem) {
          const x = q % w, y = (q - x) / w;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const X = x + dx, Y = y + dy;
            if (X < 0 || Y < 0 || X >= w || Y >= h || !sel[Y * w + X]) continue;
            const i = Y * w + X;
            let dh = Math.abs(HH[i] - HH[q]); if (dh > Math.PI) dh = 2 * Math.PI - dh;
            const lr = Math.log(Math.max(L[i], 0.05) / Math.max(L[q], 0.05));
            if (CC[q] > 0.06 && CC[i] > 0.04 && dh < 0.75 && lr > 0 && lr < (K.rimMax ?? 0.68)) best = Math.min(best, lr);
          }
        }
        if (best < 9) { for (const q of c.mem) sel[q] = 1; added++; }
        void j;
      }
      if (!added) break;
    }
    return sel;
  }
  // Petits trous enfermés dans la zone (les pois d'un champignon) : on les bouche
  function fillHoles(sel) {
    const out = new Uint8Array(n);
    const st = [];
    for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const i = y * w + x; if (!sel[i] && !out[i]) { out[i] = 1; st.push(i); } }
    for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { const i = y * w + x; if (!sel[i] && !out[i]) { out[i] = 1; st.push(i); } }
    while (st.length) { const i = st.pop(), x = i % w, y = (i - x) / w; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const j = Y * w + X; if (sel[j] || out[j]) continue; out[j] = 1; st.push(j); } }
    // les trous : non sélectionnés et non reliés à l'extérieur ; on ne bouche que les petits
    const seen = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (sel[i] || out[i] || seen[i]) continue;
      const hole = [i]; seen[i] = 1;
      for (let k = 0; k < hole.length; k++) { const q = hole[k], x = q % w, y = (q - x) / w; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const j = Y * w + X; if (sel[j] || seen[j]) continue; seen[j] = 1; hole.push(j); } }
      if (hole.length <= 6) for (const q of hole) sel[q] = 1;
    }
    return sel;
  }
  if (bg[seed]) {
    // le pixel cliqué fait partie du fond : on prend juste la partie cliquée, avec un conseil
    lastWandHint = 'Cet endroit se confond avec le fond (même couleur, sans contour) : j’ai pris seulement la zone cliquée. Ajoute le reste avec Maj+clic, ou dessine l’objet sur son propre calque.';
    return grow(w, h, [seed], partOk);
  }
  // l'objet : les zones qui ne sont pas du fond, reliées entre elles (on enjambe un trou d'1 pixel :
  // une tête et un corps séparés par une ligne de fond restent le même personnage)
  // relie les zones de l'objet (8 voisins) ; on enjambe un trou d'1 pixel seulement s'il est transparent
  // (sur un calque à part, une tête et un corps séparés restent le même personnage)
  function growObj(okPix) {
    const out = new Uint8Array(n), st = [seed];
    out[seed] = 1;
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i - x) / w;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        if (!dx && !dy) continue;
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X;
        if (out[j] || !okPix(j)) continue;
        if (Math.abs(dx) === 2 || Math.abs(dy) === 2) { const mx = x + Math.trunc(dx / 2), my = y + Math.trunc(dy / 2); if (op[my * w + mx]) continue; }
        out[j] = 1;
        st.push(j);
      }
    }
    return out;
  }
  const R2 = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx || dy) R2.push([dx, dy]);
  const obj = growObj((j) => !bg[j]);
  // Nettoyage : une zone sombre et terne, couleur proche du décor, qui ne touche l'objet que par un ou
  // deux pixels (la brique du mur contre la pointe d'une flamme) n'en fait pas partie
  const palAll = [...palF, ...palT].slice(0, 64), palIdx = new Map();
  for (let j = 0; j < n && palIdx.size < palAll.length; j++) if (bg[j] && !palIdx.has(C32[j])) palIdx.set(C32[j], j);
  const nearPal = (i) => { for (const j of palIdx.values()) if (raw(i, j) <= 0.08) return true; return false; };
  const seen = new Set([lab[seed]]);
  let dropped = false;
  for (let i = 0; i < n; i++) {
    if (!obj[i] || seen.has(lab[i])) continue;
    const c = comps[lab[i]];
    seen.add(c.id);
    let per = 0, touch = 0;
    for (const j of c.mem) {
      const x = j % w, y = (j - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (lab[q] === c.id) continue;
        per++;
        if (obj[q] && !bg[q]) touch++;
      }
    }
    if (K.thin && c.mem.length >= 8 && per && touch <= (K.thinTouch ?? 2) && touch / per < 0.15 && nearPal(c.mem[0])) {
      for (const j of c.mem) bg[j] = 1;
      dropped = true;
      if (K.why) K.why[c.id] = 'contact fin';
    }
  }
  const first = dropped ? growObj((j) => !bg[j]) : obj;
  if (K.noCut) return first;
  return hugOutline(graphCut(first));

  // Contour : une couleur qu'on trouve presque uniquement collée autour de l'objet en fait partie
  // (un contour vert très sombre sur une forêt sombre). Le mortier d'un mur, présent partout, n'est pas pris.
  function hugOutline(sel) {
    for (let pass = 0; pass < 2; pass++) {
      const tot = new Map(), hug = new Map(), cand = [];
      for (let i = 0; i < n; i++) {
        if (!op[i]) continue;
        tot.set(C32[i], (tot.get(C32[i]) || 0) + 1);
        if (sel[i]) continue;
        const x = i % w, y = (i - x) / w;
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy;
          if (X >= 0 && Y >= 0 && X < w && Y < h && sel[Y * w + X]) { near = true; break; }
        }
        if (near) { hug.set(C32[i], (hug.get(C32[i]) || 0) + 1); cand.push(i); }
      }
      let added = 0;
      for (const i of cand) {
        const c = C32[i], k = hug.get(c);
        if (k >= 3 && k / tot.get(c) >= 0.6) { sel[i] = 1; added++; }
      }
      if (!added) break;
    }
    return sel;
  }

  // ---------------------------------------------------------------- coupe de graphe (façon GrabCut)
  // Nœuds = les zones. Chaque zone « vote » objet ou décor selon ses couleurs (une couleur très présente
  // dans le décor tire vers le décor) ; couper entre deux zones voisines coûte cher si elles se
  // ressemblent, peu s'il y a un contour ou un changement net de couleur. On garde la coupe la moins chère.
  function graphCut(init) {
    const NC = comps.length, seedC = lab[seed];
    // liens entre zones voisines : somme des ressemblances le long de leur frontière
    const nbr = new Map(); // clé a*NC+b (a<b) → poids
    const sig = K.sigma ?? Math.max(0.03, thr * 0.8), lam = K.lambda ?? 1.6;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      for (const j of [x + 1 < w ? i + 1 : -1, y + 1 < h ? i + w : -1]) {
        if (j < 0 || lab[i] === lab[j]) continue;
        const a = Math.min(lab[i], lab[j]), b = Math.max(lab[i], lab[j]), d = Math.min(3, dist(i, j));
        const k = a * NC + b;
        nbr.set(k, (nbr.get(k) || 0) + lam * Math.exp(-(d * d) / (2 * sig * sig)));
      }
    }
    // zones forcées : le décor sûr (transparent, couches du fond qui touchent 2 bords) et la zone cliquée
    const hardBg = new Uint8Array(NC);
    for (const c of comps) if (!c.op || bgSet.has(c.id)) hardBg[c.id] = 1;
    let fgC = new Uint8Array(NC);
    for (let i = 0; i < n; i++) if (init[i]) fgC[lab[i]] = 1;
    fgC[seedC] = 1;
    for (let it = 0; it < 3; it++) {
      // modèles de couleurs (histogrammes des couleurs exactes) de l'objet et du décor
      const hf = new Map(), hb = new Map();
      let nf = 0, nb2 = 0;
      for (let i = 0; i < n; i++) { if (!op[i]) continue; const m = fgC[lab[i]] ? hf : hb; m.set(C32[i], (m.get(C32[i]) || 0) + 1); fgC[lab[i]] ? nf++ : nb2++; }
      if (nb2 < 30) break; // le décor est (presque) transparent : la première estimation suffit
      const K2 = new Set([...hf.keys(), ...hb.keys()]).size + 1, al = K.alpha ?? 0.1;
      const pf = (c) => ((hf.get(c) || 0) + al) / (nf + al * K2), pb = (c) => ((hb.get(c) || 0) + al) / (nb2 + al * K2);
      // capacités : source = objet, puits = décor
      const S = NC, T = NC + 1, G = new Map();
      const add = (u, v, cap) => { if (cap <= 0) return; (G.get(u) || G.set(u, new Map()).get(u)).set(v, ((G.get(u)?.get(v)) || 0) + cap); if (!G.get(v)) G.set(v, new Map()); if (!G.get(v).has(u)) G.get(v).set(u, 0); };
      const INF = 1e12;
      for (const c of comps) {
        if (!c.op) { add(c.id, T, INF); continue; }
        let df = 0, db = 0;
        for (const i of c.mem) { df -= Math.log(pf(C32[i])); db -= Math.log(pb(C32[i])); }
        // une zone qui touche le bord de l'image est plus souvent du décor
        df += (K.border ?? 1.5) * c.contact;
        if (c.id === seedC) add(S, c.id, INF);
        else if (hardBg[c.id]) add(c.id, T, INF);
        // être « objet » coûte df, être « décor » coûte db
        if (db > df) add(S, c.id, db - df); else add(c.id, T, df - db);
      }
      for (const [k, wgt] of nbr) { const a = Math.floor(k / NC), b = k % NC; add(a, b, wgt); add(b, a, wgt); }
      const side = maxflowSourceSide(G, S, T);
      const next = new Uint8Array(NC);
      for (let c = 0; c < NC; c++) if (side.has(c)) next[c] = 1;
      let same = true;
      for (let c = 0; c < NC; c++) if (next[c] !== fgC[c]) { same = false; break; }
      fgC = next;
      if (same) break;
    }
    return growObj((j) => !!fgC[lab[j]]);
  }
}
/** Flot maximum (Dinic) : renvoie les nœuds encore atteignables depuis la source (côté « objet ») */
function maxflowSourceSide(G, S, T) {
  const level = new Map();
  const bfs = () => {
    level.clear();
    level.set(S, 0);
    const q = [S];
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      for (const [v, c] of G.get(u) || []) if (c > 1e-9 && !level.has(v)) { level.set(v, level.get(u) + 1); q.push(v); }
    }
    return level.has(T);
  };
  const dfs = (u, f, it) => {
    if (u === T) return f;
    const edges = it.get(u);
    while (edges.length) {
      const v = edges[edges.length - 1], c = G.get(u).get(v);
      if (c > 1e-9 && level.get(v) === level.get(u) + 1) {
        const r = dfs(v, Math.min(f, c), it);
        if (r > 0) {
          G.get(u).set(v, c - r);
          G.get(v).set(u, G.get(v).get(u) + r);
          return r;
        }
      }
      edges.pop();
    }
    return 0;
  };
  let guard = 0;
  while (bfs() && guard++ < 200) {
    const it = new Map();
    for (const [u, m] of G) it.set(u, [...m.keys()]);
    let f, g2 = 0;
    while ((f = dfs(S, Infinity, it)) > 0 && g2++ < 100000) {}
  }
  // côté source : atteignable dans le graphe résiduel
  const seen = new Set([S]), q = [S];
  for (let h = 0; h < q.length; h++) for (const [v, c] of G.get(q[h]) || []) if (c > 1e-9 && !seen.has(v)) { seen.add(v); q.push(v); }
  return seen;
}

function wandClick(x, y, e) {
  commitFloating();
  if (x < 0 || y < 0 || x >= W() || y >= H()) {
    if (!(e.shiftKey || e.altKey || e.ctrlKey)) app.sel = null;
  } else {
    app.sel = combineSel(wandRegion(x, y), e);
    if (lastWandHint) toast(lastWandHint, 'info', 6000);
  }
  refreshUI();
  requestRender();
  return null;
}

// ================================================================ VECTORIEL
const hctx = makeCanvas(2, 2).getContext('2d');
const R2 = (v) => Math.round(v * 100) / 100;

function pointInPoly(pts, x, y) {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}

function hit(s, x, y, tol) {
  if (s.img) return pointInPoly(s.pts, x, y);
  if (s.pts.length === 1) return Math.hypot(x - s.pts[0][0], y - s.pts[0][1]) <= s.width / 2 + tol;
  const p = shapePath(s);
  if (s.fill && hctx.isPointInPath(p, x, y)) return true;
  if (s.stroke && s.width > 0) {
    hctx.lineWidth = s.width + tol * 2;
    hctx.lineCap = 'round';
    hctx.lineJoin = 'round';
    return hctx.isPointInStroke(p, x, y);
  }
  return false;
}
function topHit(shapes, x, y, tol) {
  for (let i = shapes.length - 1; i >= 0; i--) if (hit(shapes[i], x, y, tol)) return shapes[i];
  return null;
}

const vcel = () => app.doc.getCel(curLayer().id, curFrame().id);
export const selectedShapes = () => (app.mode === 'vector' ? vcel().shapes.filter((s) => app.vsel.has(s.id)) : []);

function commitVector(before) {
  const l = curLayer().id, f = curFrame().id;
  pushHistory(celEntry(l, f, before, structuredClone(vcel().shapes)));
  refreshUI();
}

function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1e-9;
  let dmax = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + b[0] * a[1] - b[1] * a[0]) / len;
    const dd = len < 1e-6 ? Math.hypot(pts[i][0] - a[0], pts[i][1] - a[1]) : d;
    if (dd > dmax) { dmax = dd; idx = i; }
  }
  if (dmax > eps) {
    const left = rdp(pts.slice(0, idx + 1), eps);
    const right = rdp(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

// Moyenne glissante (les extrémités restent en place)
function smoothPoints(pts, passes) {
  let out = pts;
  for (let k = 0; k < passes; k++) {
    out = out.map((p, i) => {
      if (i === 0 || i === out.length - 1) return p;
      const a = out[i - 1], c = out[i + 1];
      return [(a[0] + 2 * p[0] + c[0]) / 4, (a[1] + 2 * p[1] + c[1]) / 4, ...p.slice(2)];
    });
  }
  return out;
}

function vectorShapePts(tool, x0, y0, x1, y1) {
  if (tool === 'line') return [[x0, y0], [x1, y1]];
  if (tool === 'rect') return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
  const pts = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
}

function vectorDown(p, e) {
  let tool = altPick(e) ? 'picker' : app.tool;
  const alt = e.button === 2;
  const color = alt ? app.color2 : app.color;
  if (tool === 'picker') {
    pickColor(p.x, p.y, alt);
    return { move: (q) => pickColor(q.x, q.y, alt) };
  }
  if (tool === 'pointer') {
    const h = handleAt(p);
    return h ? (h.id === 'rot' ? vectorRotate(p, h.b) : vectorResize(h)) : vectorSelectDown(p, e);
  }
  if (tool === 'select') return vectorSelectDown(p, e);
  if (tool === 'lasso') return vectorLassoDown(p, e);
  if (tool === 'text') { if (editable()) textAt(p); return null; }
  if (!editable()) return null;
  const cel = vcel();
  const before = structuredClone(cel.shapes);
  // un trait transparent serait invisible : en mode Dessin, le transparent sert de gomme
  if (color === TRANSPARENT && tool !== 'bucket' && tool !== 'eraser') tool = 'eraser';

  if (tool === 'brush') {
    const s = { id: newId(), pts: [[R2(p.x), R2(p.y)]], smooth: true, closed: false, stroke: color, width: app.vectorSize, fill: null, ...(app.vectorBrush && app.vectorBrush !== 'round' ? { brush: app.vectorBrush } : {}) };
    cel.shapes.push(s);
    // stylet d'une tablette graphique : on note la pression en chaque point (la souris n'en a pas)
    const pen = app.pressure && e.pointerType === 'pen';
    const pr = (ev) => (ev && ev.pressure > 0 ? ev.pressure : 0.5);
    const raw = [pen ? [p.x, p.y, pr(e)] : [p.x, p.y]];
    const sync = (list) => {
      s.pts = list.map((r) => [R2(r[0]), R2(r[1])]);
      if (pen) s.pw = list.map((r) => Math.round(r[2] * 100) / 100);
    };
    return {
      move(q, ev) {
        const last = raw[raw.length - 1];
        if (Math.hypot(q.x - last[0], q.y - last[1]) < 0.75 / app.zoom) return;
        raw.push(pen ? [q.x, q.y, pr(ev)] : [q.x, q.y]);
        sync(raw); // courbe lisse dès le tracé
      },
      up() {
        if (raw.length > 2) {
          // on gomme les tremblements de la main (moyenne glissante), puis on simplifie sans créer d'angles
          const pts = app.smoothing ? smoothPoints(raw, 2) : raw;
          const eps = (app.smoothing ? 0.7 : 0.3) / app.zoom;
          sync(rdp(pts, eps));
          s.smooth = s.pts.length > 2;
        }
        commitVector(before);
        recentColor(color);
      },
    };
  }
  if (tool === 'eraser') {
    let changed = false;
    const er = (q) => {
      for (let i = cel.shapes.length - 1; i >= 0; i--) {
        if (hit(cel.shapes[i], q.x, q.y, app.vectorSize / 2)) {
          app.vsel.delete(cel.shapes[i].id);
          cel.shapes.splice(i, 1);
          changed = true;
        }
      }
    };
    er(p);
    return { move: er, up: () => changed && commitVector(before) };
  }
  if (tool === 'bucket') {
    for (let i = cel.shapes.length - 1; i >= 0; i--) {
      const s = cel.shapes[i];
      if (s.img || s.pts.length < 3) continue;
      if (hctx.isPointInPath(shapePath(s), p.x, p.y)) {
        s.fill = color === TRANSPARENT ? null : color; // transparent = enlever le remplissage
        commitVector(before);
        recentColor(color);
        return null;
      }
    }
    toast('Clique à l’intérieur d’une forme pour la remplir');
    return null;
  }
  // ligne / rectangle / ellipse
  p = { x: snapV(p.x), y: snapV(p.y) };
  const s = {
    id: newId(), pts: [], smooth: tool === 'ellipse', closed: tool !== 'line',
    stroke: color, width: app.vectorSize, fill: app.fillShapes && tool !== 'line' && app.color2 !== TRANSPARENT ? app.color2 : null,
    ...(app.vectorBrush && app.vectorBrush !== 'round' ? { brush: app.vectorBrush } : {}),
  };
  cel.shapes.push(s);
  const upd = (q, ev) => {
    let ex = snapV(q.x), ey = snapV(q.y);
    if (ev.shiftKey) [ex, ey] = constrain(tool, p.x, p.y, ex, ey);
    s.pts = vectorShapePts(tool, p.x, p.y, ex, ey).map((r) => [R2(r[0]), R2(r[1])]);
  };
  upd(p, e);
  return {
    move: upd,
    up(q) {
      if (Math.hypot(q.x - p.x, q.y - p.y) * app.zoom < 2) {
        cel.shapes = before;
        return;
      }
      commitVector(before);
      recentColor(color);
    },
  };
}

function vectorSelectDown(p, e) {
  const cel = vcel();
  const tol = 5 / app.zoom;
  // poignée d'un point (une seule forme sélectionnée) — outil Sélection seulement
  if (app.vsel.size === 1 && app.tool === 'select') {
    const s = cel.shapes.find((sh) => app.vsel.has(sh.id));
    if (s && !s.img) {
      const ni = s.pts.findIndex((q) => Math.hypot(q[0] - p.x, q[1] - p.y) <= 7 / app.zoom);
      if (ni >= 0) {
        if (!editable()) return null;
        const before = structuredClone(cel.shapes);
        return {
          move(q) {
            s.pts[ni] = [R2(snapV(q.x)), R2(snapV(q.y))];
          },
          up: () => commitVector(before),
        };
      }
    }
  }
  const h = topHit(cel.shapes, p.x, p.y, tol);
  // Pointeur dans le cadre de la sélection, mais pas sur un trait (forme vide) : on déplace quand même, comme l'annonce le curseur
  const box = !h && !e.shiftKey && app.tool === 'pointer' ? selBox() : null;
  const inBox = !!box && inRect(p.x, p.y, box);
  if (h || inBox) {
    const group = !inBox && !e.shiftKey && app.vsel.size > 1 && app.vsel.has(h.id);
    if (inBox) { /* la sélection reste telle quelle */ }
    else if (e.shiftKey) {
      if (app.vsel.has(h.id)) {
        app.vsel.delete(h.id);
        refreshUI();
        return null;
      }
      app.vsel.add(h.id);
    } else if (!app.vsel.has(h.id)) {
      app.vsel.clear();
      app.vsel.add(h.id);
    }
    refreshUI();
    if (!editable()) return null;
    const before = structuredClone(cel.shapes);
    const sel = cel.shapes.filter((s) => app.vsel.has(s.id));
    const orig = sel.map((s) => s.pts.map((q) => [...q]));
    let moved = false, dx = 0, dy = 0;
    return {
      move(q) {
        // un clic avec la main qui tremble un peu ne déplace rien
        if (!moved && Math.hypot(q.x - p.x, q.y - p.y) * app.zoom < 3) return;
        moved = true;
        dx = snapV(q.x - p.x);
        dy = snapV(q.y - p.y);
        sel.forEach((s, i) => (s.pts = orig[i].map((r) => [R2(r[0] + dx), R2(r[1] + dy)])));
      },
      up() {
        if (dx || dy) return commitVector(before);
        // simple clic : dans le vide du cadre = désélectionner ; sur une forme d'un groupe = elle seule
        if (!moved && (inBox || group)) app.vsel = new Set(group ? [h.id] : []);
        refreshUI();
      },
    };
  }
  if (!e.shiftKey) app.vsel.clear();
  app.marquee = { x: p.x, y: p.y, w: 0, h: 0 };
  refreshUI();
  return {
    move(q) {
      app.marquee = { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) };
    },
    up() {
      const m = app.marquee;
      app.marquee = null;
      if (m && (m.w > 0 || m.h > 0)) {
        for (const s of cel.shapes) {
          const b = bbox(s);
          if (b.x < m.x + m.w && b.x + b.w > m.x && b.y < m.y + m.h && b.y + b.h > m.y) app.vsel.add(s.id);
        }
      }
      refreshUI();
    },
  };
}

export function applyToSelection(prop, value) {
  if (app.mode !== 'vector' || !isSelTool() || !app.vsel.size || curLayer().locked) return;
  const cel = vcel();
  const before = structuredClone(cel.shapes);
  if (value === TRANSPARENT) return; // un trait transparent rendrait la forme invisible
  for (const s of cel.shapes) if (app.vsel.has(s.id) && !s.img) s[prop] = value;
  commitVector(before);
  requestRender();
}

export function nudge(dx, dy) {
  if (app.mode === 'pixel') {
    if (!app.sel) return false;
    if (!app.floating) {
      if (!selEditable()) return true;
      lift();
    }
    app.floating.x += dx;
    app.floating.y += dy;
    app.sel = floatSel(app.floating);
    requestRender();
    return true;
  }
  if (!app.vsel.size) return false;
  if (!editable()) return true;
  const cel = vcel();
  const before = structuredClone(cel.shapes);
  for (const s of cel.shapes) if (app.vsel.has(s.id)) s.pts = s.pts.map(([x, y]) => [x + dx, y + dy]);
  commitVector(before);
  requestRender();
  return true;
}

// ================================================================ Édition (copier, coller…)
export function copySel(silent = false) {
  if (app.mode === 'pixel') {
    let c;
    if (app.floating) c = cloneCanvas(app.floating.canvas);
    else if (app.sel) {
      c = selCrop(multiOn() ? compositeFrame(app.doc, app.frameIndex, 1) : celCtx().canvas, app.sel);
    } else {
      toast('Rien de sélectionné (outil Sélection, touche M)');
      return false;
    }
    app.clipboard = { mode: 'pixel', canvas: c };
  } else {
    const sh = selectedShapes();
    if (!sh.length) {
      toast('Rien de sélectionné (outil Sélection, touche M)');
      return false;
    }
    app.clipboard = { mode: 'vector', shapes: structuredClone(sh) };
  }
  if (!silent) toast('Copié');
  return true;
}

export function deleteSel() {
  if (app.mode === 'pixel') {
    if (app.floating) {
      const f = app.floating;
      app.floating = null;
      app.sel = null;
      recordFloating(f, [f.sel0 || null, null]);
    } else if (app.sel && multiOn()) {
      if (!selEditable()) return false;
      const fr = curFrame(), list = [];
      for (const l of multiLayers()) {
        if (!app.doc.cels.has(app.doc.key(l.id, fr.id))) continue;
        const ctx = celCtx(l.id, fr.id);
        list.push({ layerId: l.id, before: ctx.getImageData(0, 0, W(), H()) });
        selClear(ctx, app.sel);
      }
      commitMulti(list, fr.id);
    } else if (app.sel) {
      if (!editable()) return false;
      const ctx = celCtx();
      const before = ctx.getImageData(0, 0, W(), H());
      selClear(ctx, app.sel);
      commitPixel(before);
    }
  } else if (app.vsel.size) {
    if (!editable()) return false;
    const cel = vcel();
    const before = structuredClone(cel.shapes);
    cel.shapes = cel.shapes.filter((s) => !app.vsel.has(s.id));
    app.vsel.clear();
    commitVector(before);
  }
  requestRender();
  return true;
}

export function cutSel() {
  if (copySel(true) && deleteSel()) toast('Coupé');
}

export function paste() {
  const cb = app.clipboard;
  if (!cb) return toast('Le presse-papiers est vide');
  if (cb.mode !== app.mode) return toast('Impossible de coller entre un projet Dessin et un projet Pixel');
  if (!editable()) return;
  if (app.mode === 'pixel') {
    commitFloating();
    const ctx = celCtx();
    const before = ctx.getImageData(0, 0, W(), H());
    const x = app.sel ? app.sel.x : 0, y = app.sel ? app.sel.y : 0;
    app.floating = { canvas: cloneCanvas(cb.canvas), x, y, before, layerId: curLayer().id, frameId: curFrame().id, sel0: app.sel };
    app.sel = floatSel(app.floating);
    trimFloating(); // les pointillés collent à l'objet, pas au vide autour
  } else {
    const cel = vcel();
    const before = structuredClone(cel.shapes);
    const copies = cb.shapes.map((s) => ({ ...structuredClone(s), id: newId(), pts: s.pts.map(([x, y]) => [x + 10, y + 10]) }));
    cb.shapes = structuredClone(copies);
    cel.shapes.push(...copies);
    app.vsel = new Set(copies.map((s) => s.id));
    commitVector(before);
  }
  if (!isSelTool()) setTool('pointer');
  requestRender();
  refreshUI();
}

export function selectAll() {
  if (app.mode === 'pixel') {
    commitFloating();
    app.sel = { x: 0, y: 0, w: W(), h: H() };
  } else app.vsel = new Set(vcel().shapes.map((s) => s.id));
  if (!isSelTool()) setTool('pointer');
  requestRender();
  refreshUI();
}

export function deselect() {
  commitFloating();
  app.sel = null;
  app.vsel.clear();
  requestRender();
  refreshUI();
}

export function transform(kind) {
  if (app.mode === 'pixel' ? !selEditable() : !editable()) return;
  if (app.mode === 'pixel') {
    if (app.sel && !app.floating) lift();
    const rot = kind === 'rotCW' || kind === 'rotCCW';
    const apply = (x, w, h) => {
      if (kind === 'flipH') { x.translate(w, 0); x.scale(-1, 1); }
      else if (kind === 'flipV') { x.translate(0, h); x.scale(1, -1); }
    };
    if (app.floating) {
      const f = app.floating;
      const c = f.canvas;
      const turn = (c) => {
        const n = rot ? makeCanvas(c.height, c.width) : makeCanvas(c.width, c.height);
        const x = ctx2d(n);
        x.imageSmoothingEnabled = false;
        if (kind === 'rotCW') { x.translate(n.width, 0); x.rotate(Math.PI / 2); }
        else if (kind === 'rotCCW') { x.translate(0, n.height); x.rotate(-Math.PI / 2); }
        else apply(x, c.width, c.height);
        x.drawImage(c, 0, 0);
        return n;
      };
      if (rot) {
        // arrondi symétrique : quatre quarts de tour ramènent l'objet exactement à sa place
        f.x += Math.trunc((c.width - c.height) / 2);
        f.y += Math.trunc((c.height - c.width) / 2);
      }
      // on tourne aussi l'image d'origine : un redimensionnement après ne perd pas en qualité
      if (f.src && f.src !== c) f.src = turn(f.src);
      f.canvas = turn(c);
      if (!f.src || f.src === c) delete f.src;
      if (f.maskSrc && f.maskSrc !== f.mask) f.maskSrc = turn(f.maskSrc);
      else delete f.maskSrc;
      if (f.mask) f.mask = turn(f.mask);
      for (const p of f.parts || []) {
        if (p.src && p.src !== p.canvas) p.src = turn(p.src);
        else delete p.src;
        p.canvas = turn(p.canvas);
      }
      app.sel = floatSel(f);
    } else {
      const whole = (ctx) => {
        const tmp = cloneCanvas(ctx.canvas);
        ctx.clearRect(0, 0, W(), H());
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        if (rot) {
          // centre exact quand c'est possible, sinon une ligne de pixels sortirait du dessin
          const even = (W() - H()) % 2 === 0, mx = even ? W() / 2 : Math.floor(W() / 2), my = even ? H() / 2 : Math.floor(H() / 2);
          ctx.translate(mx, my);
          ctx.rotate(kind === 'rotCW' ? Math.PI / 2 : -Math.PI / 2);
          ctx.translate(-mx, -my);
        } else apply(ctx, W(), H());
        ctx.drawImage(tmp, 0, 0);
        ctx.restore();
      };
      if (multiOn()) {
        const fr = curFrame(), list = [];
        for (const l of multiLayers()) {
          if (!app.doc.cels.has(app.doc.key(l.id, fr.id))) continue;
          const ctx = celCtx(l.id, fr.id);
          list.push({ layerId: l.id, before: ctx.getImageData(0, 0, W(), H()) });
          whole(ctx);
        }
        commitMulti(list, fr.id);
      } else {
        const ctx = celCtx();
        const before = ctx.getImageData(0, 0, W(), H());
        whole(ctx);
        commitPixel(before);
      }
    }
    requestRender();
    return;
  }
  const cel = vcel();
  let targets = cel.shapes.filter((s) => app.vsel.has(s.id));
  let cx = app.doc.width / 2, cy = app.doc.height / 2;
  if (targets.length) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of targets) {
      const b = bbox(s);
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
    }
    cx = (x0 + x1) / 2;
    cy = (y0 + y1) / 2;
  } else targets = cel.shapes;
  if (!targets.length) return toast('Rien à transformer sur cette frame');
  const before = structuredClone(cel.shapes);
  const f = {
    flipH: ([x, y]) => [2 * cx - x, y],
    flipV: ([x, y]) => [x, 2 * cy - y],
    rotCW: ([x, y]) => [cx - (y - cy), cy + (x - cx)],
    rotCCW: ([x, y]) => [cx + (y - cy), cy - (x - cx)],
  }[kind];
  for (const s of targets) s.pts = s.pts.map((q) => f(q).map(R2));
  commitVector(before);
  requestRender();
}

// ================================================================ Pointeur : poignées de redimensionnement
const HANDLES = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]];
const CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', rot: 'grab' };
const ROT_GAP = 26; // distance (pixels d'écran) entre le haut de la sélection et la poignée ronde de rotation
/** Poignée de rotation : au-dessus de la sélection ; si elle sortait de l'écran, dessous, sinon au bord de l'écran */
function rotHandle(b) {
  const z = app.zoom, m = 14, { w, h } = viewSize();
  const top = app.panY + b.y * z - ROT_GAP, bot = app.panY + (b.y + b.h) * z + ROT_GAP;
  const y = top >= m && top <= h - m ? top : bot >= m && bot <= h - m ? bot : clamp(top, m, Math.max(m, h - m));
  const x = clamp(app.panX + (b.x + b.w / 2) * z, m, Math.max(m, w - m));
  return { x: (x - app.panX) / z, y: (y - app.panY) / z };
}

/** Rectangle englobant de la sélection (coordonnées du document) */
function selBox() {
  if (app.mode === 'pixel') return app.floating ? floatRect(app.floating) : app.sel;
  if (!app.vsel.size) return null;
  const cel = app.doc.cels.get(app.doc.key(curLayer().id, curFrame().id));
  if (!cel) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of cel.shapes) {
    if (!app.vsel.has(s.id)) continue;
    const b = bbox(s);
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return x1 > x0 || y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function handleAt(p) {
  if (app.tool !== 'pointer') return null;
  const b = selBox();
  if (!b) return null;
  // une poignée s'attrape largement par l'extérieur ; vers l'intérieur, on laisse de la place pour déplacer les petits objets
  const px = 1 / app.zoom, inner = (len) => Math.min(7 * px, Math.max(px, len / 4));
  const near = (d, f, len) => (f === 0 ? d >= -7 * px && d <= inner(len) : f === 1 ? d <= 7 * px && d >= -inner(len) : Math.abs(d) <= inner(len));
  // objet très fin (une ligne) : les poignées du milieu ne se prennent que par l'extérieur, le trait lui-même se déplace
  const thin = (d, f, len) => len < 12 * px && (f === 0 ? d > -3 * px : d < 3 * px);
  // poignée ronde au-dessus : rotation
  const r = rotHandle(b);
  if (Math.hypot(p.x - r.x, p.y - r.y) <= 8 / app.zoom) return { id: 'rot', b: { ...b } };
  for (const [id, fx, fy] of HANDLES) {
    const dx = p.x - (b.x + fx * b.w), dy = p.y - (b.y + fy * b.h);
    if (!near(dx, fx, b.w) || !near(dy, fy, b.h)) continue;
    if ((fx === 0.5 && thin(dy, fy, b.h)) || (fy === 0.5 && thin(dx, fx, b.w))) continue;
    return { id, fx, fy, b: { ...b } };
  }
  return null;
}

/** Nouveau rectangle quand on tire la poignée h jusqu'au point q (Maj = garder les proportions) */
function resizeRect(h, q, keepRatio, pixel) {
  const b = h.b;
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
  if (h.fx === 0) x0 = q.x; else if (h.fx === 1) x1 = q.x;
  if (h.fy === 0) y0 = q.y; else if (h.fy === 1) y1 = q.y;
  if (keepRatio && h.fx !== 0.5 && h.fy !== 0.5 && b.w && b.h) {
    const k = Math.max(Math.abs(x1 - x0) / b.w, Math.abs(y1 - y0) / b.h);
    if (h.fx === 0) x0 = x1 - b.w * k; else x1 = x0 + b.w * k;
    if (h.fy === 0) y0 = y1 - b.h * k; else y1 = y0 + b.h * k;
  }
  if (pixel) [x0, y0, x1, y1] = [x0, y0, x1, y1].map(Math.round);
  const min = pixel ? 1 : 1 / app.zoom;
  // on ne laisse pas la zone se retourner : taille minimale du côté tiré
  if (x1 - x0 < min) h.fx === 0 ? (x0 = x1 - min) : (x1 = x0 + min);
  if (y1 - y0 < min) h.fy === 0 ? (y0 = y1 - min) : (y1 = y0 + min);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Pixel art : tirer une poignée agrandit ou réduit la ZONE sélectionnée (on attrape plus ou moins de pixels),
 * sans changer la taille du dessin. Une sélection de forme libre garde sa forme : on ajoute ou on coupe
 * seulement la partie gagnée ou perdue par le cadre.
 */
function pixelResize(h) {
  if (app.floating) commitFloating();
  const s0 = app.sel;
  if (!s0) return null;
  const old = s0.mask ? selToArray(s0) : null, w = W();
  h.b = { x: s0.x, y: s0.y, w: s0.w, h: s0.h };
  return {
    move(q, ev) {
      const r = resizeRect(h, q, ev.shiftKey, true);
      const x0 = clamp(r.x, 0, W()), y0 = clamp(r.y, 0, H()), x1 = clamp(r.x + r.w, 0, W()), y1 = clamp(r.y + r.h, 0, H());
      if (x1 <= x0 || y1 <= y0) return;
      if (!old) {
        app.sel = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        return;
      }
      const a = new Uint8Array(w * H()), b = h.b;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const inOld = x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
        a[y * w + x] = inOld ? old[y * w + x] : 1;
      }
      app.sel = selFromArray(a) || app.sel;
    },
    up: () => refreshUI(),
  };
}

// ---------------------------------------------------------------- rotation libre de la sélection
/** Angle (degrés entiers) depuis le centre, avec Maj = crans de 15° et un aimant sur 0 / 90 / 180 / 270° */
function rotAngle(c, p0, q, shift, start = 0) {
  let deg = start + ((Math.atan2(q.y - c.y, q.x - c.x) - Math.atan2(p0.y - c.y, p0.x - c.x)) * 180) / Math.PI;
  deg = ((deg % 360) + 540) % 360 - 180;
  if (shift) deg = Math.round(deg / 15) * 15;
  else {
    deg = Math.round(deg);
    const k = Math.round(deg / 90) * 90;
    if (Math.abs(deg - k) <= 3) deg = k;
  }
  return deg === -180 ? 180 : deg;
}

/** Scale2x (EPX) : double l'image en arrondissant les diagonales, sans inventer de couleur */
function scale2x(S, w, h) {
  const W = w * 2, D = new Uint32Array(W * h * 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const P = S[y * w + x];
      const A = y > 0 ? S[(y - 1) * w + x] : P, B = x < w - 1 ? S[y * w + x + 1] : P;
      const C = x > 0 ? S[y * w + x - 1] : P, E = y < h - 1 ? S[(y + 1) * w + x] : P;
      const o = y * 2 * W + x * 2;
      D[o] = C === A && C !== E && A !== B ? A : P;
      D[o + 1] = A === B && A !== C && B !== E ? B : P;
      D[o + W] = E === C && E !== B && C !== A ? C : P;
      D[o + W + 1] = B === E && B !== A && E !== C ? E : P;
    }
  }
  return D;
}

/**
 * Prépare une image pour la rotation pixel art (méthode « RotSprite ») : agrandie ×8 avec Scale2x,
 * ce qui garde les traits continus et les formes rondes une fois tournées. Plus petit facteur pour les très grandes zones.
 */
export function rotationSource(src) {
  const w = src.width, h = src.height;
  let S = new Uint32Array(ctx2d(src).getImageData(0, 0, w, h).data.buffer.slice(0));
  const n = w * h, passes = n <= 128 * 128 ? 3 : n <= 256 * 256 ? 2 : n <= 512 * 512 ? 1 : 0;
  let k = 1;
  for (let i = 0; i < passes; i++, k *= 2) S = scale2x(S, w * k, h * k);
  return { S, w, h, k };
}

/** Géométrie d'une rotation : taille de l'image tournée, cos / sin exacts pour les quarts de tour */
function rotGeom(w, h, deg) {
  deg = ((Math.round(deg * 1000) / 1000) % 360 + 360) % 360;
  const quarter = deg % 90 === 0, a = (deg * Math.PI) / 180;
  const cos = quarter ? Math.round(Math.cos(a)) : Math.cos(a), sin = quarter ? Math.round(Math.sin(a)) : Math.sin(a);
  const W2 = quarter ? (deg % 180 ? h : w) : Math.max(1, Math.ceil(Math.abs(w * cos) + Math.abs(h * sin) - 1e-6));
  const H2 = quarter ? (deg % 180 ? w : h) : Math.max(1, Math.ceil(Math.abs(w * sin) + Math.abs(h * cos) - 1e-6));
  return { quarter, cos, sin, W2, H2 };
}

/** Échantillonne l'image agrandie tournée, avec un petit décalage (ox, oy) de la grille de pixels */
function rotSample(R, g, ox, oy) {
  const { S, w, h, k } = R, K = w * k, { cos, sin, W2, H2 } = g;
  const D = new Uint32Array(W2 * H2), cx = w / 2, cy = h / 2, cx2 = W2 / 2, cy2 = H2 / 2;
  for (let y = 0; y < H2; y++) {
    const dy = y + 0.5 + oy - cy2;
    for (let x = 0; x < W2; x++) {
      const dx = x + 0.5 + ox - cx2;
      const sx = dx * cos + dy * sin + cx, sy = -dx * sin + dy * cos + cy;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
      D[y * W2 + x] = S[Math.floor(sy * k) * K + Math.floor(sx * k)];
    }
  }
  return D;
}

/** Pixels « orphelins » : différents de leurs 4 voisins, alors qu'au moins 3 voisins ont la même couleur */
function orphanAt(D, W, H, i) {
  const x = i % W, y = (i / W) | 0, P = D[i];
  const n = [x > 0 ? D[i - 1] : 0, x < W - 1 ? D[i + 1] : 0, y > 0 ? D[i - W] : 0, y < H - 1 ? D[i + W] : 0];
  if (n[0] === P || n[1] === P || n[2] === P || n[3] === P) return null;
  for (let j = 0; j < 4; j++) {
    let c = 0;
    for (let m = 0; m < 4; m++) if (n[m] === n[j]) c++;
    if (c >= 3) return n[j];
  }
  return null;
}

/**
 * Note d'une image tournée (plus bas = mieux) : des contours courts, pas de pixels isolés parasites,
 * et surtout chaque couleur garde son nombre de pixels (un œil d'un pixel ne doit pas disparaître).
 */
function rotScore(D, W, H, R) {
  const solo = soloColors(R), counts = new Map();
  let s = 0;
  for (let i = 0; i < D.length; i++) {
    const x = i % W, P = D[i];
    if (x < W - 1 && P !== D[i + 1]) s++;
    if (i + W < D.length && P !== D[i + W]) s++;
    if (!solo.has(P) && orphanAt(D, W, H, i) !== null) s += 4;
    counts.set(P, (counts.get(P) || 0) + 1);
  }
  for (const [c, n] of R.counts) {
    if (!(c >>> 24)) continue;
    const m = counts.get(c) || 0;
    // une couleur qui disparaît complètement coûte très cher
    s += Math.abs(m - n) * 6 + (m === 0 ? 200 : 0);
  }
  return s;
}

/** Couleurs qui sont déjà des détails d'un seul pixel dans le dessin d'origine (un œil, un reflet…), et nombre de pixels de chaque couleur */
function soloColors(R) {
  if (R.solo) return R.solo;
  const { w, h } = R, src = new Uint32Array(w * h), k = R.k, K = w * k;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src[y * w + x] = R.S[(y * k + (k >> 1)) * K + x * k + (k >> 1)];
  R.solo = new Set();
  R.counts = new Map();
  for (let i = 0; i < src.length; i++) {
    if (orphanAt(src, w, h, i) !== null) R.solo.add(src[i]);
    R.counts.set(src[i], (R.counts.get(src[i]) || 0) + 1);
  }
  return R.solo;
}

/**
 * Rotation pixel par pixel : le pixel art reste net (ni flou ni bords à moitié transparents),
 * les traits ne se cassent pas et les formes ne se trouent pas. Renvoie un nouveau canvas assez grand.
 * Pour les petits dessins, plusieurs placements de la grille sont essayés et le plus propre est gardé,
 * puis les pixels isolés créés par la rotation sont nettoyés. `opts.off` impose le placement (pour le masque).
 */
export function rotatePixels(src, deg, opts = {}) {
  const R = src.S ? src : rotationSource(src);
  const g = rotGeom(R.w, R.h, deg);
  let off = opts.off || [0, 0], D;
  if (g.quarter) D = rotSample(R, g, 0, 0);
  else if (opts.off) D = rotSample(R, g, off[0], off[1]);
  else {
    // petit dessin : on cherche le placement de grille qui donne le résultat le plus propre
    const steps = g.W2 * g.H2 <= 96 * 96 ? [0, 0.25, 0.5, 0.75] : g.W2 * g.H2 <= 192 * 192 ? [0, 0.5] : [0];
    let best = Infinity;
    for (const oy of steps) for (const ox of steps) {
      const T = rotSample(R, g, ox, oy), sc = steps.length > 1 ? rotScore(T, g.W2, g.H2, R) : 0;
      if (sc < best) { best = sc; D = T; off = [ox, oy]; }
    }
  }
  if (!g.quarter && opts.clean !== false) {
    // nettoyage : les pixels isolés et les trous d'un pixel créés par la rotation reprennent la couleur de leurs voisins
    const solo = soloColors(R), fix = [];
    for (let i = 0; i < D.length; i++) {
      const c = orphanAt(D, g.W2, g.H2, i);
      if (c !== null && !solo.has(D[i])) fix.push(i, c);
    }
    for (let j = 0; j < fix.length; j += 2) D[fix[j]] = fix[j + 1];
  }
  const out = makeCanvas(g.W2, g.H2), img = ctx2d(out).createImageData(g.W2, g.H2);
  new Uint32Array(img.data.buffer).set(D);
  ctx2d(out).putImageData(img, 0, 0);
  out.rotOff = off;
  return out;
}

/** Pixel art : la poignée ronde fait tourner les pixels sélectionnés autour de leur centre */
function pixelRotate(p0) {
  if (!app.floating) {
    if (!selEditable()) return null;
    lift();
  }
  const f = app.floating;
  // on repart toujours de l'image d'origine : tourner plusieurs fois de suite n'abîme pas le dessin
  let base = f.rot && f.rot.out === f.canvas ? f.rot : null;
  if (!base) {
    // une sélection rectangle reçoit un masque plein : une fois tournée, elle garde sa forme penchée
    // (sinon elle deviendrait un grand carré qui attrape ce qu'il y a autour)
    if (!f.mask) {
      const m = makeCanvas(f.canvas.width, f.canvas.height), mx = ctx2d(m);
      mx.fillStyle = '#fff';
      mx.fillRect(0, 0, m.width, m.height);
      f.mask = m;
    }
    base = {
      deg: 0,
      c: { x: f.x + f.canvas.width / 2, y: f.y + f.canvas.height / 2 },
      canvas: rotationSource(f.canvas),
      mask: f.mask ? rotationSource(f.mask) : null,
      parts: (f.parts || []).map((p) => rotationSource(p.canvas)),
    };
  }
  // objet déplacé depuis la dernière rotation (souris, flèches…) : le centre le suit
  else base.c = { x: base.c.x + f.x - base.x, y: base.c.y + f.y - base.y };
  const c = base.c, start = base.deg;
  let last = null;
  const apply = (deg) => {
    f.canvas = rotatePixels(base.canvas, deg);
    // le masque et les calques suivent exactement le même placement que l'image
    const o = { off: f.canvas.rotOff };
    if (base.mask) f.mask = rotatePixels(base.mask, deg, { ...o, clean: false });
    (f.parts || []).forEach((p, i) => base.parts[i] && (p.canvas = rotatePixels(base.parts[i], deg, o)));
    f.x = Math.round(c.x - f.canvas.width / 2);
    f.y = Math.round(c.y - f.canvas.height / 2);
    app.sel = floatSel(f);
  };
  return {
    move(q, ev) {
      if (app.floating !== f) return;
      const deg = rotAngle(c, p0, q, ev.shiftKey, start);
      app.rotating = { deg, ...c };
      if (deg === last) return;
      last = deg;
      apply(deg);
    },
    up() {
      app.rotating = null;
      if (last !== null && app.floating === f) {
        base.deg = last;
        base.out = f.canvas;
        base.x = f.x;
        base.y = f.y;
        f.rot = base;
        // la suite (retourner, redimensionner…) repart de l'image tournée
        f.src = f.canvas;
        if (f.mask) f.maskSrc = f.mask;
        for (const p of f.parts || []) p.src = p.canvas;
      }
      refreshUI();
    },
  };
}

/** Dessin : la poignée ronde fait tourner les traits sélectionnés (et les images) autour du centre de la sélection */
let vecPivot = null;
function vectorRotate(p0, b) {
  if (!editable()) return null;
  const cel = vcel();
  const before = structuredClone(cel.shapes);
  const sel = cel.shapes.filter((s) => app.vsel.has(s.id));
  const orig = sel.map((s) => s.pts.map((q) => [...q]));
  // tourner plusieurs fois de suite : même pivot (le centre du cadre change avec l'angle, la forme se promènerait)
  const key = [...app.vsel].sort().join(), v = vecPivot, near = (p, q) => Math.abs(p - q) < 0.1;
  const c = v && v.key === key && near(v.b.w, b.w) && near(v.b.h, b.h) ? { x: v.c.x + b.x - v.b.x, y: v.c.y + b.y - v.b.y } : { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  let moved = false;
  return {
    move(q, ev) {
      const deg = rotAngle(c, p0, q, ev.shiftKey), a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
      moved = moved || deg !== 0;
      app.rotating = { deg, ...c };
      sel.forEach((s, i) => (s.pts = orig[i].map(([x, y]) => [R2(c.x + (x - c.x) * cos - (y - c.y) * sin), R2(c.y + (x - c.x) * sin + (y - c.y) * cos)])));
    },
    up() {
      app.rotating = null;
      if (!moved) return;
      vecPivot = { key, b: selBox(), c };
      commitVector(before);
    },
  };
}

function vectorResize(h) {
  if (!editable()) return null;
  const cel = vcel();
  const before = structuredClone(cel.shapes);
  const sel = cel.shapes.filter((s) => app.vsel.has(s.id));
  const orig = sel.map((s) => s.pts.map((q) => [...q]));
  const b = h.b, m = Math.max(0, ...sel.map((s) => (s.img ? 0 : (s.width || 0) / 2)));
  let moved = false;
  return {
    move(q, ev) {
      moved = true;
      const r = resizeRect(h, { x: snapV(q.x), y: snapV(q.y) }, ev.shiftKey, false);
      // l'épaisseur du trait ne s'étire pas : on étire l'intérieur du cadre pour que le bord suive vraiment la souris
      const sx = b.w - 2 * m > 1e-6 ? Math.max(0.01, r.w - 2 * m) / (b.w - 2 * m) : 1, sy = b.h - 2 * m > 1e-6 ? Math.max(0.01, r.h - 2 * m) / (b.h - 2 * m) : 1;
      sel.forEach((s, i) => (s.pts = orig[i].map(([x, y]) => [R2(r.x + m + (x - b.x - m) * sx), R2(r.y + m + (y - b.y - m) * sy)])));
    },
    up: () => moved && commitVector(before),
  };
}

function drawHandles(ctx, X, Y, accent) {
  if (app.tool !== 'pointer') return;
  const b = selBox();
  if (!b) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (app.mode === 'vector') {
    ctx.lineWidth = 1;
    ctx.strokeStyle = accent;
    ctx.strokeRect(Math.round(X(b.x)) + 0.5, Math.round(Y(b.y)) + 0.5, Math.round(X(b.x + b.w) - X(b.x)), Math.round(Y(b.y + b.h) - Y(b.y)));
  }
  // poignée ronde de rotation, reliée au milieu du haut de la sélection (et l'angle pendant qu'on tourne)
  const r = rotHandle(b), rx = Math.round(X(r.x)) + 0.5, ry = Math.round(Y(r.y)) + 0.5;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rx, Math.round(Y(clamp(r.y, b.y, b.y + b.h))));
  ctx.lineTo(rx, ry);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(rx, ry, 6, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (app.rotating) {
    const label = `${Math.round(app.rotating.deg)}°`;
    ctx.font = '600 12px Inter, "Segoe UI", sans-serif';
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(10,14,22,.85)';
    ctx.fillRect(rx + 12, ry - 10, tw, 20);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, rx + 18, ry + 4);
  }
  for (const [, fx, fy] of HANDLES) {
    const hx = Math.round(X(b.x + fx * b.w)), hy = Math.round(Y(b.y + fy * b.h));
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.fillRect(hx - 4, hy - 4, 8, 8);
    ctx.strokeRect(hx - 4 + 0.5, hy - 4 + 0.5, 7, 7);
  }
}

/** Curseur de la souris selon l'outil et ce qu'il y a sous la souris */
export function cursorAt(p) {
  if (app.tool === 'hand') return 'grab';
  if (app.mode === 'pixel' && (app.tool === 'wand' || app.tool === 'select' || app.tool === 'lasso')) {
    // au-dessus de la sélection : on peut la déplacer
    const inside = app.floating ? inRect(p.x, p.y, floatRect(app.floating)) : app.sel && inRect(p.x, p.y, app.sel);
    return inside ? 'move' : 'crosshair';
  }
  if (app.tool !== 'pointer') return 'crosshair';
  const h = handleAt(p);
  if (h) return CURSORS[h.id];
  const b = selBox();
  if (b && p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h) return 'move';
  return 'default';
}

// ================================================================ Superposition (curseur, sélection…)
function ants(ctx, x, y, w, h) {
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = '#000';
  ctx.lineDashOffset = 0;
  ctx.strokeRect(x, y, w, h);
  ctx.strokeStyle = '#fff';
  ctx.lineDashOffset = 4;
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
}

export const SYM_TOOLS = ['pencil', 'eraser', 'line', 'rect', 'ellipse'];
/** Contour d'une sélection de forme libre (segments fusionnés, calculés une fois par masque) */
function maskEdges(m) {
  if (m._e) return m._e;
  const w = m.width, h = m.height, a = maskData(m), at = (i, j) => (i >= 0 && j >= 0 && i < w && j < h ? a[j * w + i] : 0), e = [];
  for (let j = 0; j <= h; j++) {
    let st = -1;
    for (let i = 0; i <= w; i++) {
      const edge = i < w && at(i, j) !== at(i, j - 1);
      if (edge && st < 0) st = i;
      if (!edge && st >= 0) { e.push([st, j, i, j]); st = -1; }
    }
  }
  for (let i = 0; i <= w; i++) {
    let st = -1;
    for (let j = 0; j <= h; j++) {
      const edge = j < h && at(i, j) !== at(i - 1, j);
      if (edge && st < 0) st = j;
      if (!edge && st >= 0) { e.push([i, st, i, j]); st = -1; }
    }
  }
  return (m._e = e);
}
function antsMask(ctx, s, X, Y) {
  const p = new Path2D();
  for (const [a, b, c, d] of maskEdges(s.mask)) {
    p.moveTo(Math.round(X(s.x + a)) + 0.5, Math.round(Y(s.y + b)) + 0.5);
    p.lineTo(Math.round(X(s.x + c)) + 0.5, Math.round(Y(s.y + d)) + 0.5);
  }
  ctx.save();
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = '#000';
  ctx.stroke(p);
  ctx.strokeStyle = '#fff';
  ctx.lineDashOffset = 4;
  ctx.stroke(p);
  ctx.restore();
}

export function drawToolOverlay(ctx, z, ox, oy) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const X = (v) => ox + v * z, Y = (v) => oy + v * z;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2f8cff';
  if (app.gradLine) {
    // ligne du dégradé : de la couleur 1 vers la couleur 2
    const { a, b } = app.gradLine;
    ctx.save();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.beginPath(); ctx.moveTo(X(a.x), Y(a.y)); ctx.lineTo(X(b.x), Y(b.y)); ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    for (const [pt, col] of [[a, app.color], [b, app.color2]]) {
      ctx.fillStyle = col === TRANSPARENT ? '#fff' : col;
      ctx.beginPath(); ctx.arc(X(pt.x), Y(pt.y), 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }
  if (app.lasso?.length > 1) {
    // tracé du lasso en cours (fermé en pointillés jusqu'au point de départ)
    const pth = new Path2D();
    app.lasso.forEach(([u, v], i) => (i ? pth.lineTo(X(u), Y(v)) : pth.moveTo(X(u), Y(v))));
    pth.closePath();
    ctx.save();
    ctx.fillStyle = 'rgba(47,140,255,.10)';
    ctx.fill(pth, 'evenodd');
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#000';
    ctx.stroke(pth);
    ctx.strokeStyle = '#fff';
    ctx.lineDashOffset = 4;
    ctx.stroke(pth);
    ctx.restore();
  }
  if (app.mode === 'pixel') {
    if (app.sel?.mask) antsMask(ctx, app.sel, X, Y);
    else if (app.sel) ants(ctx, Math.round(X(app.sel.x)) + 0.5, Math.round(Y(app.sel.y)) + 0.5, Math.round(app.sel.w * z) - 1, Math.round(app.sel.h * z) - 1);
    if ((app.symH || app.symV) && SYM_TOOLS.includes(app.tool)) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255,0,170,.85)';
      ctx.beginPath();
      if (app.symH) { const ax = Math.round(X(W() / 2)) + 0.5; ctx.moveTo(ax, Y(0)); ctx.lineTo(ax, Y(H())); }
      if (app.symV) { const ay = Math.round(Y(H() / 2)) + 0.5; ctx.moveTo(X(0), ay); ctx.lineTo(X(W()), ay); }
      ctx.stroke();
      ctx.restore();
    }
    drawHandles(ctx, X, Y, accent);
    if (app.hover && !app.playing && !isSelTool() && app.tool !== 'picker' && app.tool !== 'hand') {
      const s = app.tool === 'bucket' ? 1 : app.pixelSize;
      const o = Math.floor((s - 1) / 2);
      const hx = Math.floor(app.hover.x) - o, hy = Math.floor(app.hover.y) - o;
      const rx = Math.round(X(hx)) + 0.5, ry = Math.round(Y(hy)) + 0.5, rw = Math.round(s * z) - 1;
      const kind = app.tool === 'bucket' ? 'square' : app.pixelBrush || 'square';
      if (kind !== 'square' && s > 1) {
        // forme du crayon : les pixels qui seront peints
        ctx.fillStyle = app.tool === 'eraser' || app.color === TRANSPARENT ? 'rgba(255,255,255,.35)' : 'rgba(47,140,255,.35)';
        for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) if (inBrush(kind === 'spray' ? 'round' : kind, s, i, j, hx + i, hy + j)) ctx.fillRect(X(hx + i), Y(hy + j), z, z);
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0,0,0,.7)';
      ctx.strokeRect(rx - 1, ry - 1, rw + 2, rw + 2);
      ctx.strokeStyle = app.tool === 'eraser' || app.color === TRANSPARENT ? '#fff' : accent;
      ctx.strokeRect(rx, ry, rw, rw);
    }
    return;
  }
  const cel = app.doc.cels.get(app.doc.key(curLayer().id, curFrame().id));
  if (cel && app.vsel.size) {
    const sel = cel.shapes.filter((s) => app.vsel.has(s.id));
    ctx.lineWidth = 1;
    for (const s of sel) {
      const b = bbox(s);
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = accent;
      ctx.strokeRect(Math.round(X(b.x)) + 0.5, Math.round(Y(b.y)) + 0.5, Math.round(b.w * z), Math.round(b.h * z));
      ctx.setLineDash([]);
    }
    if (sel.length === 1 && !sel[0].img && app.tool === 'select') {
      for (const [x, y] of sel[0].pts) {
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.rect(Math.round(X(x)) - 4, Math.round(Y(y)) - 4, 8, 8);
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  drawHandles(ctx, X, Y, accent);
  if (app.marquee) {
    const m = app.marquee;
    ctx.fillStyle = 'rgba(47,140,255,.08)';
    ctx.fillRect(X(m.x), Y(m.y), m.w * z, m.h * z);
    ants(ctx, Math.round(X(m.x)) + 0.5, Math.round(Y(m.y)) + 0.5, Math.round(m.w * z), Math.round(m.h * z));
  }
  if (app.hover && !app.playing && (app.tool === 'brush' || app.tool === 'eraser')) {
    const r = Math.max(1.5, (app.vectorSize / 2) * z);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.beginPath();
    ctx.arc(X(app.hover.x), Y(app.hover.y), r + 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = app.tool === 'eraser' || app.color === TRANSPARENT ? '#fff' : accent;
    ctx.beginPath();
    ctx.arc(X(app.hover.x), Y(app.hover.y), r, 0, Math.PI * 2);
    ctx.stroke();
  }
}

