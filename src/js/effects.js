// Effets pixel art : contour et ombre portée, autour de la sélection ou de tout le calque
import { app, curLayer, refreshUI } from './state.js';
import { structural } from './history.js';
import { requestRender } from './view.js';
import { commitFloating, selToArray } from './tools.js';
import { form, toast } from './dialogs.js';
import { ctx2d, hexToRgba } from './util.js';

/** Masque des pixels « source » d'une image : visibles, et dans la sélection s'il y en a une */
function sourceMask(D, w, h, region) {
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (D[i * 4 + 3] && (!region || region[i])) m[i] = 1;
  return m;
}
/** Grossit un masque d'un pixel (diag : avec les coins) */
function dilate(m, w, h, diag) {
  const o = new Uint8Array(m);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (m[i]) continue;
    const n = (x > 0 && m[i - 1]) || (x < w - 1 && m[i + 1]) || (y > 0 && m[i - w]) || (y < h - 1 && m[i + w]) ||
      (diag && ((x > 0 && y > 0 && m[i - w - 1]) || (x < w - 1 && y > 0 && m[i - w + 1]) || (x > 0 && y < h - 1 && m[i + w - 1]) || (x < w - 1 && y < h - 1 && m[i + w + 1])));
    if (n) o[i] = 1;
  }
  return o;
}

/**
 * Contour : les pixels vides autour du dessin prennent la couleur (inside : le bord intérieur du dessin à la place).
 * Ombre : une copie du dessin, décalée de (dx, dy), posée seulement dans le vide (elle passe derrière).
 */
export function outlineData(img, region, { color, size = 1, diag = true, inside = false }) {
  const { width: w, height: h, data: D } = img, [r, g, b, a] = hexToRgba(color);
  const src = sourceMask(D, w, h, region);
  let n = 0;
  if (inside) {
    // bord intérieur : les pixels du dessin qui touchent le vide
    const empty = src.map((v) => 1 - v);
    let grown = empty;
    for (let k = 0; k < size; k++) grown = dilate(grown, w, h, diag);
    for (let i = 0; i < w * h; i++) if (src[i] && grown[i]) { D[i * 4] = r; D[i * 4 + 1] = g; D[i * 4 + 2] = b; D[i * 4 + 3] = a; n++; }
    return n;
  }
  let grown = src;
  for (let k = 0; k < size; k++) grown = dilate(grown, w, h, diag);
  for (let i = 0; i < w * h; i++) {
    if (!grown[i] || src[i] || D[i * 4 + 3]) continue;
    D[i * 4] = r; D[i * 4 + 1] = g; D[i * 4 + 2] = b; D[i * 4 + 3] = a;
    n++;
  }
  return n;
}
export function shadowData(img, region, { color, dx = 1, dy = 1, alpha = 1 }) {
  const { width: w, height: h, data: D } = img, [r, g, b] = hexToRgba(color);
  const src = sourceMask(D, w, h, region);
  let n = 0;
  const A = Math.round(255 * Math.max(0, Math.min(1, alpha)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = x - dx, sy = y - dy;
    if (sx < 0 || sy < 0 || sx >= w || sy >= h || !src[sy * w + sx]) continue;
    const o = (y * w + x) * 4;
    if (D[o + 3]) continue;
    D[o] = r; D[o + 1] = g; D[o + 2] = b; D[o + 3] = A;
    n++;
  }
  return n;
}

/** Pixels perdus : efface ceux qui n'ont aucun voisin (lone) et bouche les trous d'un pixel (holes) */
export function cleanData(img, region, { lone = true, holes = true } = {}) {
  const { width: w, height: h } = img, D = new Uint32Array(img.data.buffer), S = D.slice();
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : S[y * w + x]);
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (region && !region[i]) continue;
    if (S[i] >>> 24) {
      if (!lone) continue;
      let near = false;
      for (let b = -1; b <= 1 && !near; b++) for (let a = -1; a <= 1; a++) if ((a || b) && at(x + a, y + b) >>> 24) { near = true; break; }
      if (!near) { D[i] = 0; n++; }
    } else if (holes) {
      const v = [at(x, y - 1), at(x - 1, y), at(x + 1, y), at(x, y + 1)];
      if (!v.every((c) => c >>> 24)) continue;
      // la couleur la plus présente autour
      D[i] = v.reduce((m, c) => (v.filter((k) => k === c).length > v.filter((k) => k === m).length ? c : m), v[0]);
      n++;
    }
  }
  return n;
}
const EFFECTS = { outline: outlineData, shadow: shadowData, clean: cleanData };

/** Applique un effet à la sélection (ou au calque entier), sur la frame actuelle ou toutes les frames ; un seul Ctrl+Z */
export function applyEffect(kind, opts, allFrames = false) {
  const d = app.doc;
  if (!d || d.mode !== 'pixel') return 0;
  const l = curLayer();
  if (l.locked) { toast('Ce calque est verrouillé', 'warn'); return 0; }
  commitFloating();
  const region = app.sel ? selToArray(app.sel) : null;
  const frames = allFrames ? d.frames : [d.frames[app.frameIndex]];
  let n = 0;
  structural(() => {
    for (const f of frames) {
      if (!d.hasContent(l.id, f.id)) continue;
      const ctx = ctx2d(d.getCel(l.id, f.id)), img = ctx.getImageData(0, 0, d.width, d.height);
      const k = EFFECTS[kind](img, region, opts);
      if (k) { ctx.putImageData(img, 0, 0); d.updateFlag(l.id, f.id); n += k; }
    }
    if (!n) return false;
  });
  if (n) { requestRender(); refreshUI(); }
  return n;
}

const where = () => ({ name: 'all', label: 'Sur toutes les frames du calque (sinon : cette frame seulement)', type: 'checkbox', value: false });
const zone = () => (app.sel || app.floating ? 'de la sélection' : `du calque « ${curLayer().name} »`);

export async function outlineDialog() {
  if (app.doc?.mode !== 'pixel') return;
  const r = await form(`Contour ${zone()}`, [
    { name: 'color', label: 'Couleur', type: 'color', value: app.color2 && app.color2 !== 'transparent' ? app.color2 : '#000000' },
    { name: 'size', label: 'Épaisseur (pixels)', type: 'number', value: 1, min: 1, max: 8 },
    { name: 'diag', label: 'Coins arrondis (sans les diagonales)', type: 'checkbox', value: false },
    { name: 'inside', label: 'À l’intérieur du dessin (le bord est recoloré au lieu d’être agrandi)', type: 'checkbox', value: false },
    where(),
  ], 'Ajouter le contour');
  if (!r) return;
  const n = applyEffect('outline', { color: r.color, size: Math.max(1, Math.min(8, r.size || 1)), diag: !r.diag, inside: r.inside }, r.all);
  toast(n ? `Contour ajouté (${n} pixels) · Ctrl+Z pour annuler` : 'Rien à entourer ici : dessine ou sélectionne quelque chose d’abord', n ? 'ok' : 'warn');
}
export async function shadowDialog() {
  if (app.doc?.mode !== 'pixel') return;
  const r = await form(`Ombre portée ${zone()}`, [
    { name: 'color', label: 'Couleur', type: 'color', value: '#000000' },
    { name: 'dx', label: 'Décalage horizontal (pixels, négatif = à gauche)', type: 'number', value: 1, min: -16, max: 16 },
    { name: 'dy', label: 'Décalage vertical (pixels, négatif = en haut)', type: 'number', value: 1, min: -16, max: 16 },
    { name: 'opacity', label: 'Opacité (%)', type: 'number', value: 100, min: 5, max: 100 },
    where(),
  ], 'Ajouter l’ombre');
  if (!r) return;
  const n = applyEffect('shadow', { color: r.color, dx: Math.round(r.dx || 0), dy: Math.round(r.dy || 0), alpha: (r.opacity ?? 100) / 100 }, r.all);
  toast(n ? `Ombre ajoutée (${n} pixels) · Ctrl+Z pour annuler` : 'Pas d’ombre possible ici : dessine ou sélectionne quelque chose d’abord', n ? 'ok' : 'warn');
}
