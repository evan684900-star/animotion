// Outils en plus : sélection (inverser, agrandir, centrer…), frames (copier, inverser, aller-retour…),
// animation automatique d'un calque, recadrage, mise à l'échelle, statistiques.
import { app, on, curLayer, curFrame, refreshUI, store } from './state.js';
import { newId } from './doc.js';
import { structural, historyDepth } from './history.js';
import { requestRender, fitView } from './view.js';
import { compositeFrame, bbox } from './render.js';
import * as Tl from './tools.js';
import { applyEffect } from './effects.js';
import { form, modal, toast } from './dialogs.js';
import { ctx2d, makeCanvas, scaleNearest, canvasToBytes, rgbToHex, hexToRgba, el } from './util.js';

const MAX = 8192;

// ------------------------------------------------------------ Sélection
/** Inverser : tout ce qui n'était pas sélectionné le devient */
export function invertSelection() {
  const d = app.doc;
  if (!d) return;
  if (d.mode === 'vector') {
    const all = d.getCel(curLayer().id, curFrame().id).shapes;
    app.vsel = new Set(all.filter((s) => !app.vsel.has(s.id)).map((s) => s.id));
  } else {
    if (app.floating) Tl.commitFloating();
    const a = Tl.selToArray(app.sel);
    for (let i = 0; i < a.length; i++) a[i] = a[i] ? 0 : 1;
    Tl.setSelectionArray(a);
  }
  if (!Tl.isSelTool()) Tl.setTool('pointer');
  refreshUI();
  requestRender();
}

/** Agrandit (n > 0) ou réduit (n < 0) la zone sélectionnée, d'un pixel à la fois, en gardant sa forme */
export function growSelection(n) {
  const d = app.doc;
  if (d?.mode !== 'pixel') return;
  if (app.floating) Tl.commitFloating();
  if (!app.sel) return toast('Sélectionne d’abord une zone (touche M)');
  const w = d.width, h = d.height;
  let a = Tl.selToArray(app.sel);
  for (let k = 0; k < Math.abs(n); k++) {
    const o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let any = false, all = true;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const X = x + i, Y = y + j, v = X >= 0 && Y >= 0 && X < w && Y < h && a[Y * w + X];
        if (v) any = true; else all = false;
      }
      o[y * w + x] = (n > 0 ? any : all) ? 1 : 0;
    }
    a = o;
  }
  if (!a.some((v) => v)) return toast('La sélection est déjà au plus petit');
  Tl.setSelectionArray(a);
}

/** Rectangle des pixels dessinés d'un canvas (null si vide) */
export function contentBox(c) {
  const w = c.width, h = c.height, D = new Uint32Array(ctx2d(c).getImageData(0, 0, w, h).data.buffer);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (D[y * w + x] >>> 24) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
const union = (a, b) => {
  if (!a || !b) return a || b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Centre la sélection (ou tout le calque s'il n'y en a pas) dans le canevas. axis : 'x', 'y' ou 'xy' */
export function centerSelection(axis = 'xy') {
  const d = app.doc;
  if (!d) return;
  const go = (b) => [axis.includes('x') ? Math.round((d.width - b.w) / 2 - b.x) : 0, axis.includes('y') ? Math.round((d.height - b.h) / 2 - b.y) : 0];
  if (d.mode === 'vector') {
    const had = app.vsel.size > 0, cel = d.getCel(curLayer().id, curFrame().id);
    if (!had) app.vsel = new Set(cel.shapes.map((s) => s.id));
    const b = Tl.selectedShapes().map(bbox).reduce(union, null);
    if (b) {
      const [dx, dy] = go(b);
      if (dx || dy) Tl.nudge(dx, dy);
    } else toast('Rien à centrer sur ce calque', 'warn');
    if (!had) app.vsel.clear();
  } else {
    const had = !!app.sel;
    if (!had) app.sel = contentBox(d.getCel(curLayer().id, curFrame().id));
    if (!app.sel) return toast('Rien à centrer sur ce calque', 'warn');
    Tl.nudge(0, 0); // soulève la sélection
    const f = app.floating, b = f && contentBox(f.canvas);
    if (b) {
      const [dx, dy] = go({ ...b, x: b.x + f.x, y: b.y + f.y });
      Tl.nudge(dx, dy);
    }
    Tl.commitFloating();
    if (!had) app.sel = null;
  }
  refreshUI();
  requestRender();
}

/** Copie la sélection sur place, prête à être déplacée, sans toucher au presse-papiers */
export function duplicateSelection() {
  const keep = app.clipboard;
  if (Tl.copySel(true)) Tl.paste();
  app.clipboard = keep;
}

let lastSel = null;
/** Désélectionner en se souvenant de la zone (pour la reprendre avec Ctrl+Maj+D) */
export function deselect() {
  Tl.commitFloating();
  if (app.mode === 'pixel' ? app.sel : app.vsel.size) lastSel = { doc: app.doc, sel: app.sel, ids: [...app.vsel], w: app.doc.width, h: app.doc.height };
  Tl.deselect();
}
export function reselect() {
  const l = lastSel;
  if (!l || l.doc !== app.doc || l.w !== app.doc.width || l.h !== app.doc.height) return toast('Aucune sélection à reprendre');
  Tl.commitFloating();
  if (app.mode === 'pixel') app.sel = l.sel;
  else {
    const here = new Set(app.doc.getCel(curLayer().id, curFrame().id).shapes.map((s) => s.id));
    app.vsel = new Set(l.ids.filter((id) => here.has(id)));
  }
  if (!Tl.isSelTool()) Tl.setTool('pointer');
  refreshUI();
  requestRender();
}

// ------------------------------------------------------------ Calques et frames : ranger
/** Déplace un élément de a vers l'emplacement b */
const moved = (list, a, b) => { const [x] = list.splice(a, 1); list.splice(b, 0, x); };
export function moveFrameTo(from, to) {
  const n = app.doc.frames.length;
  to = Math.max(0, Math.min(n - 1, to));
  if (from === to || from < 0 || from >= n) return;
  structural(() => { moved(app.doc.frames, from, to); app.frameIndex = to; });
}
export function moveLayerTo(from, to) {
  const n = app.doc.layers.length;
  to = Math.max(0, Math.min(n - 1, to));
  if (from === to || from < 0 || from >= n) return;
  structural(() => { moved(app.doc.layers, from, to); app.layerIndex = to; });
}
/** N'afficher que ce calque ; recommencer réaffiche tout */
export function soloLayer(i) {
  const L = app.doc.layers, alone = L.length > 1 && L.every((l, k) => l.visible === (k === i));
  structural(() => { L.forEach((_, k) => { app.doc.layers[k].visible = alone || k === i; }); });
}

/** Frames concernées : celles du tag choisi, sinon toutes */
function range() {
  const d = app.doc, t = app.playTag && d.tags?.find((x) => x.id === app.playTag);
  return (t && d.tagRange(t)) || [0, d.frames.length - 1];
}
export function reverseFrames() {
  const [a, b] = range();
  if (b <= a) return toast('Il faut au moins 2 frames');
  structural(() => {
    const F = app.doc.frames;
    // un tag garde sa place : ses bornes suivent la position, pas la frame
    const tags = (app.doc.tags || []).map((t) => [t, app.doc.tagRange(t)]);
    F.splice(a, b - a + 1, ...F.slice(a, b + 1).reverse());
    for (const [t, r] of tags) if (r) { t.from = F[r[0]].id; t.to = F[r[1]].id; }
  });
  toast(`Frames ${a + 1} à ${b + 1} inversées`, 'ok');
}
function cloneFrame(src) {
  const d = app.doc, f = d.makeFrame(src.duration);
  for (const l of d.layers) {
    const c = d.cels.get(d.key(l.id, src.id));
    if (!c) continue;
    d.cels.set(d.key(l.id, f.id), d.copyCel(c));
    d.updateFlag(l.id, f.id);
  }
  return f;
}
/** Aller-retour : ajoute les frames à l'envers, pour une boucle sans saut (1 2 3 4 → 1 2 3 4 3 2) */
export function pingPongFrames() {
  const [a, b] = range();
  if (b - a < 2) return toast('Il faut au moins 3 frames pour un aller-retour');
  structural(() => {
    const d = app.doc, back = d.frames.slice(a + 1, b).reverse().map(cloneFrame);
    const t = app.playTag && d.tags.find((x) => x.id === app.playTag);
    d.frames.splice(b + 1, 0, ...back);
    if (t) { t.from = d.frames[a].id; t.to = back[back.length - 1].id; }
  });
  toast(`${b - a - 1} frames ajoutées : l’animation revient en douceur à son début`, 'ok');
}

let frameClip = null;
export const hasFrameClip = () => frameClip?.mode === app.mode;
export function copyFrame() {
  Tl.commitFloating();
  const d = app.doc, f = curFrame();
  frameClip = {
    mode: d.mode, w: d.width, h: d.height, duration: f.duration, doc: d,
    cels: d.layers.map((l, i) => { const c = d.cels.get(d.key(l.id, f.id)); return c && d.hasContent(l.id, f.id) ? { id: l.id, i, c: d.copyCel(c) } : null; }).filter(Boolean),
  };
  refreshUI();
  toast('Frame copiée : colle-la où tu veux, même dans un autre projet');
}
export function pasteFrame() {
  const k = frameClip;
  if (!k) return toast('Aucune frame copiée');
  if (k.mode !== app.mode) return toast('Impossible de coller entre un projet Dessin et un projet Pixel');
  structural(() => {
    const d = app.doc, f = d.makeFrame(k.duration);
    d.frames.splice(app.frameIndex + 1, 0, f);
    app.frameIndex++;
    for (const it of k.cels) {
      let l = k.doc === d && d.layers.find((x) => x.id === it.id);
      if (!l) {
        // autre projet, ou calque supprimé depuis : même étage (les calques manquants sont créés)
        while (d.layers.length <= it.i) d.layers.push(d.makeLayer('Calque ' + (d.layers.length + 1)));
        l = d.layers[it.i];
      }
      const cel = d.getCel(l.id, f.id);
      if (d.mode === 'pixel') { ctx2d(cel).drawImage(it.c, 0, 0); d.updateFlag(l.id, f.id); }
      else cel.shapes.push(...structuredClone(it.c.shapes).map((s) => ({ ...s, id: newId() })));
    }
  });
  toast('Frame collée', 'ok');
}
export async function goToFrame() {
  const n = app.doc.frames.length;
  const r = await form('Aller à la frame', [{ name: 'n', label: `Numéro (1 à ${n})`, type: 'number', value: app.frameIndex + 1, min: 1, max: n }], 'Y aller');
  if (!r?.n) return;
  Tl.commitFloating();
  app.frameIndex = Math.max(0, Math.min(n - 1, Math.round(r.n) - 1));
  app.vsel.clear();
  refreshUI();
  requestRender();
}

// ------------------------------------------------------------ Animer un calque tout seul
export const MOVES = [
  ['right', 'Défiler vers la droite (boucle parfaite)'], ['left', 'Défiler vers la gauche (boucle parfaite)'],
  ['down', 'Défiler vers le bas (boucle parfaite)'], ['up', 'Défiler vers le haut (boucle parfaite)'],
  ['float', 'Flotter (monte et descend doucement)'], ['bounce', 'Rebondir'], ['shake', 'Trembler'],
  ['spin', 'Tourner sur lui-même'], ['blink', 'Clignoter'], ['fade', 'Apparaître en fondu (pixel art)'],
];
/** Position du calque à l'étape k sur n (décalage, rotation, opacité). Boucle : l'étape n retombe sur l'étape 0. */
export function moveStep(kind, k, n, amp, W, H) {
  const t = k / n, o = { dx: 0, dy: 0, rot: 0, alpha: 1, wrap: false };
  switch (kind) {
    case 'right': return { ...o, dx: Math.round(t * W), wrap: true };
    case 'left': return { ...o, dx: -Math.round(t * W), wrap: true };
    case 'down': return { ...o, dy: Math.round(t * H), wrap: true };
    case 'up': return { ...o, dy: -Math.round(t * H), wrap: true };
    case 'float': return { ...o, dy: Math.round(-Math.sin(t * Math.PI * 2) * amp) };
    case 'bounce': return { ...o, dy: Math.round(-Math.abs(Math.sin(t * Math.PI)) * amp) };
    case 'shake': {
      if (!k) return o;
      const r = (s) => { const v = Math.sin((k + 1) * s) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };
      return { ...o, dx: Math.round(r(12.9898) * amp), dy: Math.round(r(78.233) * amp) };
    }
    case 'spin': return { ...o, rot: t * 360 };
    case 'blink': return { ...o, alpha: t < 0.5 ? 1 : 0 };
    case 'fade': return { ...o, alpha: n > 1 ? (k + 1) / n : 1 };
  }
  return o;
}
/** Anime le calque actuel sur n frames à partir de la frame actuelle (les frames qui manquent sont créées, décor compris) */
export function animateLayer(kind, n, amp = 4) {
  const d = app.doc, l = curLayer();
  n = Math.max(2, Math.min(240, Math.round(n) || 8));
  if (l.locked) { toast('Ce calque est verrouillé', 'warn'); return false; }
  Tl.commitFloating();
  const first = curFrame(), start = app.frameIndex;
  if (!d.hasContent(l.id, first.id)) { toast('Ce calque est vide sur cette frame : dessine d’abord ce qui doit bouger', 'warn'); return false; }
  if (kind === 'fade' && d.mode !== 'pixel') { toast('Le fondu marche seulement en pixel art', 'warn'); return false; }
  const W = d.width, H = d.height, src = d.copyCel(d.cels.get(d.key(l.id, first.id)));
  const box = d.mode === 'pixel' ? contentBox(src) : src.shapes.map(bbox).reduce(union, null);
  const spinSrc = kind === 'spin' && d.mode === 'pixel' ? Tl.selCrop(src, box) : null;
  const done = structural(() => {
    for (let k = 0; k < n; k++) {
      if (start + k >= d.frames.length) d.frames.push(cloneFrame(first));
      const f = d.frames[start + k], m = moveStep(kind, k, n, amp, W, H), cel = d.getCel(l.id, f.id);
      const copies = m.wrap ? [[0, 0], [-Math.sign(m.dx) * W, -Math.sign(m.dy) * H]].filter(([x, y], i) => !i || x || y) : [[0, 0]];
      if (d.mode === 'pixel') {
        const ctx = ctx2d(cel);
        ctx.clearRect(0, 0, W, H);
        ctx.save();
        ctx.globalAlpha = m.alpha;
        if (spinSrc && Math.round(m.rot) % 360) {
          const c = Tl.rotatePixels(spinSrc, Math.round(m.rot));
          const im = c.canvas || c;
          ctx.drawImage(im, Math.round(box.x + (box.w - im.width) / 2), Math.round(box.y + (box.h - im.height) / 2));
        } else if (m.alpha) for (const [x, y] of copies) ctx.drawImage(src, m.dx + x, m.dy + y);
        ctx.restore();
        d.updateFlag(l.id, f.id);
      } else {
        const cx = box.x + box.w / 2, cy = box.y + box.h / 2, c = Math.cos((m.rot * Math.PI) / 180), s = Math.sin((m.rot * Math.PI) / 180);
        cel.shapes = !m.alpha ? [] : copies.flatMap(([ox, oy]) => src.shapes.map((sh) => ({
          ...structuredClone(sh), id: newId(),
          pts: sh.pts.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s + m.dx + ox, cy + (x - cx) * s + (y - cy) * c + m.dy + oy]),
        })));
      }
    }
  });
  app.vsel.clear();
  requestRender();
  refreshUI();
  return done;
}
export async function animateLayerDialog() {
  if (!app.doc) return;
  const r = await form(`Animer le calque « ${curLayer().name} »`, [
    { name: 'kind', label: 'Mouvement', type: 'select', value: 'float', options: MOVES.filter((m) => m[0] !== 'fade' || app.mode === 'pixel') },
    { name: 'n', label: 'Nombre de frames', type: 'number', value: 8, min: 2, max: 240, hint: 'Le calque est redessiné à partir de la frame actuelle ; les frames qui manquent sont créées avec le reste du décor' },
    { name: 'amp', label: 'Force du mouvement en pixels (flotter, rebondir, trembler)', type: 'number', value: app.mode === 'pixel' ? 3 : 20, min: 1, max: 2000 },
  ], 'Animer');
  if (!r) return;
  if (animateLayer(r.kind, r.n, Math.max(1, r.amp || 1))) toast('Calque animé : Entrée pour lire, Ctrl+Z pour annuler', 'ok', 4000);
}

// ------------------------------------------------------------ Canevas : recadrer, changer l'échelle
/** Zone dessinée de tout le projet (toutes les frames, calques de référence exclus) */
export function projectBox() {
  const d = app.doc;
  let b = null;
  for (const l of d.layers) {
    if (l.ref) continue;
    for (const f of d.frames) {
      if (!d.hasContent(l.id, f.id)) continue;
      const c = d.cels.get(d.key(l.id, f.id));
      b = union(b, d.mode === 'pixel' ? contentBox(c) : c.shapes.map(bbox).reduce(union, null));
    }
  }
  if (!b) return null;
  const x0 = Math.max(0, Math.floor(b.x)), y0 = Math.max(0, Math.floor(b.y));
  const x1 = Math.min(d.width, Math.ceil(b.x + b.w)), y1 = Math.min(d.height, Math.ceil(b.y + b.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
/** Recadre le canevas sur un rectangle (il peut dépasser : le canevas s'agrandit) */
export function cropTo(r) {
  const d = app.doc;
  if (!r || (r.x === 0 && r.y === 0 && r.w === d.width && r.h === d.height)) return false;
  structural(() => d.resize(r.w, r.h, { x: -r.x, y: -r.y }));
  app.sel = null;
  fitView();
  refreshUI();
  return true;
}
export async function cropDialog() {
  if (!app.doc) return;
  Tl.commitFloating();
  const sel = app.mode === 'pixel' && app.sel;
  const b = sel ? { x: sel.x, y: sel.y, w: sel.w, h: sel.h } : projectBox();
  if (!b) return toast('Le projet est vide : rien à recadrer', 'warn');
  const r = await form(sel ? 'Recadrer sur la sélection' : 'Recadrer sur le dessin', [
    { name: 'm', label: 'Marge autour (pixels)', type: 'number', value: 0, min: 0, max: 512, hint: `Zone trouvée : ${b.w} × ${b.h} px, sur toutes les frames` },
  ], 'Recadrer');
  if (!r) return;
  const m = Math.max(0, Math.min(512, Math.round(r.m || 0)));
  const ok = cropTo({ x: b.x - m, y: b.y - m, w: Math.min(MAX, b.w + 2 * m), h: Math.min(MAX, b.h + 2 * m) });
  toast(ok ? `Canevas : ${app.doc.width} × ${app.doc.height}` : 'Le canevas est déjà à la bonne taille', ok ? 'ok' : 'info');
}
/** Change la taille de tout le projet (dessin compris), sans flou en pixel art */
export function scaleProject(k) {
  const d = app.doc, w = Math.round(d.width * k), h = Math.round(d.height * k);
  if (k === 1 || !(k > 0)) return false;
  if (w < 1 || h < 1 || w > MAX || h > MAX) { toast(`Trop grand ou trop petit : ${w} × ${h} (maximum ${MAX})`, 'warn'); return false; }
  Tl.commitFloating();
  structural(() => {
    for (const key of [...d.cels.keys()]) {
      const c = d.cels.get(key);
      d.cels.set(key, d.mode === 'pixel' ? scaleNearest(c, w, h) : { shapes: c.shapes.map((s) => ({ ...s, width: s.width ? s.width * k : s.width, pts: s.pts.map(([x, y]) => [x * k, y * k]) })) });
    }
    d.width = w;
    d.height = h;
    d.updateAllFlags();
  });
  app.sel = null;
  fitView();
  refreshUI();
  return true;
}
export async function scaleDialog() {
  const d = app.doc;
  if (!d) return;
  const opts = [[2, '× 2'], [3, '× 3'], [4, '× 4'], [8, '× 8'], [0.5, '÷ 2'], [0.25, '÷ 4']].map(([k, t]) => [k, `${t} → ${Math.round(d.width * k)} × ${Math.round(d.height * k)}`]);
  const r = await form('Agrandir ou réduire le projet', [
    { name: 'k', label: 'Nouvelle taille', type: 'select', value: 2, options: opts, hint: d.mode === 'pixel' ? 'Le dessin change de taille avec le canevas. Agrandir reste parfaitement net ; réduire perd des pixels' : 'Le dessin change de taille avec le canevas, épaisseur des traits comprise' },
  ], 'Appliquer');
  if (r && scaleProject(Number(r.k))) toast(`Projet : ${app.doc.width} × ${app.doc.height}`, 'ok');
}

// ------------------------------------------------------------ Nettoyer les pixels perdus
export async function cleanDialog() {
  if (app.doc?.mode !== 'pixel') return;
  const r = await form('Nettoyer le dessin', [
    { name: 'lone', label: 'Effacer les pixels isolés (aucun voisin)', type: 'checkbox', value: true },
    { name: 'holes', label: 'Boucher les trous d’un seul pixel', type: 'checkbox', value: true },
    { name: 'all', label: 'Sur toutes les frames du calque (sinon : cette frame seulement)', type: 'checkbox', value: false },
  ], 'Nettoyer');
  if (!r) return;
  const n = applyEffect('clean', { lone: r.lone, holes: r.holes }, r.all);
  toast(n ? `${n} pixels nettoyés · Ctrl+Z pour annuler` : 'Déjà tout propre !', n ? 'ok' : 'info');
}

// ------------------------------------------------------------ Image dans le presse-papiers, statistiques
export async function copyImage() {
  if (!app.doc) return;
  Tl.commitFloating();
  try {
    const k = app.mode === 'pixel' ? Math.max(1, Math.min(app.render.scale || 1, Math.floor(4096 / Math.max(app.doc.width, app.doc.height)) || 1)) : 1;
    const bytes = await canvasToBytes(compositeFrame(app.doc, app.frameIndex, k));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
    toast('Image copiée : colle-la dans Discord, un document…', 'ok');
  } catch {
    toast('Copie impossible ici : utilise plutôt Exporter → Image PNG', 'warn', 4000);
  }
}
export function projectStats() {
  const d = app.doc, c = compositeFrame(d, app.frameIndex, 1), D = ctx2d(c).getImageData(0, 0, d.width, d.height).data;
  const colors = new Map();
  let filled = 0;
  for (let i = 0; i < D.length; i += 4) if (D[i + 3]) { filled++; const k = (D[i] << 16) | (D[i + 1] << 8) | D[i + 2]; colors.set(k, (colors.get(k) || 0) + 1); }
  let ms = 0, cels = 0;
  d.frames.forEach((f, i) => { ms += d.duration(i); for (const l of d.layers) if (d.hasContent(l.id, f.id)) cels++; });
  return {
    size: `${d.width} × ${d.height}`, frames: d.frames.length, layers: d.layers.length, seconds: ms / 1000, cels, filled,
    percent: Math.round((filled / (d.width * d.height)) * 1000) / 10, colors: colors.size, undo: historyDepth(),
    top: [...colors].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => [rgbToHex(k >> 16, (k >> 8) & 255, k & 255), n]),
  };
}
export function showStats() {
  if (!app.doc) return;
  Tl.commitFloating();
  const s = projectStats(), box = el('div', 'stats');
  const row = (k, v) => `<div class="stats-row"><span>${k}</span><b>${v}</b></div>`;
  box.innerHTML = row('Taille', s.size) + row('Durée', s.seconds.toFixed(2) + ' s') + row('Frames', s.frames) + row('Calques', s.layers) +
    row('Cases dessinées', s.cels) + row('Surface dessinée (cette frame)', s.percent + ' %') + row('Couleurs (cette frame)', s.colors) + row('Annulations possibles', s.undo);
  if (app.mode === 'pixel' && s.top.length) {
    const sw = el('div', 'swatches');
    for (const [hex, n] of s.top) { const i = el('i', 'sw'); i.style.background = hex; i.title = `${hex} · ${n} px`; sw.appendChild(i); }
    box.append(el('p', 'muted', 'Couleurs les plus utilisées'), sw);
  }
  return modal({ title: 'Statistiques : ' + app.fileName, content: box });
}

// ------------------------------------------------------------ Couleurs : nuances et tri
const toHsl = (hex) => {
  const [r, g, b] = hexToRgba(hex).map((v) => v / 255), M = Math.max(r, g, b), m = Math.min(r, g, b), l = (M + m) / 2, d = M - m;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1)), h = M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, Math.min(1, s), l];
};
const fromHsl = (h, s, l) => {
  const f = (n) => { const k = (n + (((h % 360) + 360) % 360) / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return rgbToHex(f(0), f(8), f(4));
};
/** 9 nuances, du sombre au clair, couleur d'origine au milieu. Les ombres tirent vers le bleu, les lumières vers le jaune. */
export function shades(hex) {
  if (!hex || hex === 'transparent') return [];
  const [h, s, l] = toHsl(hex);
  const toward = (a, b, k) => a + ((((b - a) % 360) + 540) % 360 - 180) * k;
  return [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((i) => {
    if (!i) return hex;
    const k = Math.abs(i) / 5;
    return fromHsl(s ? toward(h, i < 0 ? 240 : 55, k * 0.18) : h, s, i < 0 ? l * (1 - k) : l + (1 - l) * k);
  });
}
/** Range la palette : les gris d'abord, puis par teinte, du sombre au clair */
export function sortPalette() {
  const key = (c) => { const [h, s, l] = toHsl(c); return s < 0.12 || l < 0.04 || l > 0.97 ? [-1, l] : [Math.round(h / 24) % 15, l]; };
  app.palette = [...app.palette].filter((c) => c !== 'transparent').sort((a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1]; });
  refreshUI();
  toast('Palette rangée par couleur');
}
export function addShades() {
  const add = shades(app.color).filter((c, i, a) => a.indexOf(c) === i && !app.palette.includes(c));
  app.palette = [...app.palette, ...add];
  refreshUI();
  toast(add.length ? `${add.length} nuances ajoutées à la palette` : 'Ces nuances sont déjà dans la palette');
}

// ------------------------------------------------------------ Réglages retrouvés d'une session à l'autre
const kept = () => ({ palette: app.palette, name: app.paletteName, recent: app.recentColors, onion: { before: app.onion.before, after: app.onion.after, opacity: app.onion.opacity }, guides: app.guides });
export function initMemory() {
  const m = store('memory');
  const hex = (l) => Array.isArray(l) && l.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c));
  if (m) {
    if (hex(m.palette) && m.palette.length) { app.palette = m.palette; app.paletteName = String(m.name || 'Animotion'); }
    if (Array.isArray(m.recent)) app.recentColors = m.recent.filter((c) => c === 'transparent' || hex([c])).slice(0, 16);
    if (m.onion) for (const k of ['before', 'after', 'opacity']) if (Number.isFinite(m.onion[k])) app.onion[k] = m.onion[k];
    if (['', 'center', 'thirds'].includes(m.guides)) app.guides = m.guides;
  }
  let last = JSON.stringify(kept());
  on('ui', () => { const s = JSON.stringify(kept()); if (s !== last) { last = s; store('memory', kept()); } });
}
export function setGuides(g) {
  app.guides = app.guides === g ? '' : g;
  requestRender();
  refreshUI();
}
