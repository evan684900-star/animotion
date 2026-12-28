import { app, hooks, markDirty, refreshUI } from './state.js';
import { requestRender } from './view.js';

const undoStack = [];
const redoStack = [];
const MAX = 100;
// Mémoire maximale gardée pour pouvoir annuler : au-delà, on oublie les plus vieilles actions
// (sinon une longue animation en grande taille finit par faire planter l'appli)
const BUDGET = 384 * 1024 * 1024;
const sizeOf = (e) => e.bytes || 0;
let used = 0;
function trim() {
  while (undoStack.length > 1 && (undoStack.length > MAX || used > BUDGET)) used -= sizeOf(undoStack.shift());
}

export function pushHistory(entry) {
  undoStack.push(entry);
  used += sizeOf(entry);
  for (const e of redoStack) used -= sizeOf(e);
  redoStack.length = 0;
  trim();
  markDirty();
  refreshUI();
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

function afterChange() {
  const d = app.doc;
  app.layerIndex = Math.min(app.layerIndex, d.layers.length - 1);
  app.frameIndex = Math.min(app.frameIndex, d.frames.length - 1);
  // Dessin : les traits sélectionnés qui existent encore restent sélectionnés
  const shapes = d.mode === 'vector' && app.vsel.size ? d.cels.get(d.key(d.layers[app.layerIndex]?.id, d.frames[app.frameIndex]?.id))?.shapes || [] : [];
  app.vsel = new Set(shapes.filter((s) => app.vsel.has(s.id)).map((s) => s.id));
  // canevas devenu plus petit : pas de cadre de sélection dans le vide
  const s = app.sel;
  if (s && !app.floating && (s.x + s.w > d.width || s.y + s.h > d.height)) app.sel = null;
  markDirty();
  requestRender();
  refreshUI();
}

export function undo() {
  hooks.commitPending();
  const e = undoStack.pop();
  if (!e) return;
  e.undo();
  redoStack.push(e);
  afterChange();
}

export function redo() {
  hooks.commitPending();
  const e = redoStack.pop();
  if (!e) return;
  e.redo();
  undoStack.push(e);
  afterChange();
}

export function clearHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  used = 0;
}
/** Mémoire utilisée par l'historique (octets, approximatif) */
export const historyBytes = () => used;
export const historyDepth = () => undoStack.length;

/** Rectangle des pixels qui diffèrent entre deux images de même taille (null si identiques) */
function diffBox(a, b) {
  const w = a.width, h = a.height, A = new Uint32Array(a.data.buffer), B = new Uint32Array(b.data.buffer);
  let y0 = -1, y1 = -1;
  for (let y = 0; y < h && y0 < 0; y++) for (let x = 0, i = y * w; x < w; x++, i++) if (A[i] !== B[i]) { y0 = y; break; }
  if (y0 < 0) return null;
  for (let y = h - 1; y >= y0 && y1 < 0; y--) for (let x = 0, i = y * w; x < w; x++, i++) if (A[i] !== B[i]) { y1 = y; break; }
  let x0 = w, x1 = -1;
  for (let y = y0; y <= y1; y++) {
    const r = y * w;
    for (let x = 0; x < x0; x++) if (A[r + x] !== B[r + x]) { x0 = x; break; }
    for (let x = w - 1; x > x1; x--) if (A[r + x] !== B[r + x]) { x1 = x; break; }
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
/** Deux images identiques (rien à annuler) ? */
export const samePixels = (a, b) => a.width === b.width && a.height === b.height && !diffBox(a, b);
function cropData(img, r) {
  const out = new ImageData(r.w, r.h), S = new Uint32Array(img.data.buffer), D = new Uint32Array(out.data.buffer);
  for (let j = 0; j < r.h; j++) D.set(S.subarray((r.y + j) * img.width + r.x, (r.y + j) * img.width + r.x + r.w), j * r.w);
  return out;
}

// Modification d'une seule cel (dessin)
// En pixel art, on ne garde que le rectangle qui a changé (pas l'image entière deux fois)
export function celEntry(layerId, frameId, before, after) {
  if (before instanceof ImageData && after instanceof ImageData && before.width === after.width && before.height === after.height) {
    const r = diffBox(before, after) || { x: 0, y: 0, w: 1, h: 1 };
    const b = cropData(before, r), a = cropData(after, r);
    const put = (data) => {
      const d = app.doc;
      d.getCel(layerId, frameId).getContext('2d', { willReadFrequently: true }).putImageData(data, r.x, r.y);
      d.updateFlag(layerId, frameId);
    };
    return { undo: () => put(b), redo: () => put(a), bytes: 2 * r.w * r.h * 4 };
  }
  const bytes = before instanceof ImageData ? before.data.length * 2 : 0;
  return {
    undo: () => app.doc.setCelData(layerId, frameId, before),
    redo: () => app.doc.setCelData(layerId, frameId, after),
    bytes,
  };
}

// Modification de structure (calques, frames, taille…) : on photographie tout le document
function snap() {
  return { doc: app.doc.snapshot(), li: app.layerIndex, fi: app.frameIndex };
}
function restore(s) {
  app.doc.restore(s.doc);
  app.layerIndex = s.li;
  app.frameIndex = s.fi;
}

/** Mémoire propre à une photo du document : seulement les cels qui ne sont pas partagées avec la précédente */
function snapBytes(a, b) {
  const d = app.doc, per = d.mode === 'pixel' ? d.width * d.height * 4 : 2000;
  let n = 0;
  for (const [k, c] of b.doc.cels) if (a.doc.cels.get(k) !== c) n++;
  return 4096 + n * per;
}

export function structural(fn) {
  hooks.commitPending();
  const before = snap();
  const res = fn();
  if (res === false) return false;
  const after = snap();
  pushHistory({ undo: () => restore(before), redo: () => restore(after), bytes: snapBytes(before, after) });
  afterChange();
  return true;
}
