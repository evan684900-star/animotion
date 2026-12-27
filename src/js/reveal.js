// Une animation créée d'un coup par Claude (code, projet complet) est « redessinée » sous les yeux de l'utilisateur :
// la souris fantôme peint la première frame calque par calque, puis les changements des frames suivantes.
// Purement visuel : le vrai dessin est déjà en place et n'est jamais touché (la vue affiche app.reveal à sa place).
import { app, refreshUI } from './state.js';
import { requestRender } from './view.js';
import { drawFrame } from './render.js';
import { makeCanvas, ctx2d } from './util.js';
import { ghostOn, animateSteps, wait } from './ghost.js';

const PEN_FRAMES = 8; // frames dessinées au stylo ; les autres défilent
const FLIP_FRAMES = 24;
const STOP = Symbol('arrêt');

/** Ce qui change entre deux images, en petits blocs rangés par couleur (comme on choisit une couleur, puis la suivante) */
export function changedBlocks(from, to, w, h) {
  const a = new Uint32Array(from.buffer), b = new Uint32Array(to.buffer);
  const s = Math.max(1, Math.ceil(Math.sqrt((w * h) / 16384)));
  const out = [];
  for (let y = 0; y < h; y += s) for (let x = 0; x < w; x += s) {
    let hit = -1;
    for (let j = y; j < Math.min(h, y + s) && hit < 0; j++) for (let i = x; i < Math.min(w, x + s); i++) if (a[j * w + i] !== b[j * w + i]) { hit = b[j * w + i]; break; }
    if (hit >= 0) out.push({ x, y, s, col: hit });
  }
  const rank = new Map();
  for (const o of out) if (!rank.has(o.col)) rank.set(o.col, rank.size);
  return out.sort((p, q) => rank.get(p.col) - rank.get(q.col));
}

/** Montre les frames start à start + n - 1. layerIds : calques à dessiner (les autres sont déjà là). */
export async function revealFrames(start, n, layerIds) {
  const d = app.doc;
  if (!d || d.mode !== 'pixel' || !ghostOn() || n < 1) return;
  const W = d.width, H = d.height, back = app.frameIndex;
  const stage = makeCanvas(W, H), sctx = ctx2d(stage);
  const image = (fi, layers) => {
    const c = makeCanvas(W, H);
    drawFrame(ctx2d(c), Object.create(d, { layers: { value: layers } }), fi, [1, 0, 0, 1, 0, 0]);
    return c;
  };
  let stopped = false, shown = back;
  // un clic ou une touche de l'utilisateur : on arrête la mise en scène, il voit tout de suite le résultat
  const stop = () => { stopped = true; };
  addEventListener('pointerdown', stop, true);
  addEventListener('keydown', stop, true);
  const render = () => {
    if (stopped || app.doc !== d || app.frameIndex !== shown || app.playing) throw STOP;
    requestRender();
  };
  const go = (fi) => {
    render();
    app.frameIndex = shown = fi;
    app.reveal = { frameId: d.frames[fi].id, canvas: stage };
    refreshUI();
    requestRender();
  };
  const paint = async (target, ms) => {
    const px = (c) => ctx2d(c).getImageData(0, 0, W, H).data;
    const steps = changedBlocks(px(stage), px(target), W, H).map(({ x, y, s }) => ({
      x: x + s / 2, y: y + s / 2,
      run: () => { sctx.clearRect(x, y, s, s); sctx.drawImage(target, x, y, s, s, x, y, s, s); },
    }));
    await animateSteps(steps, render, ms);
  };
  try {
    const ids = new Set(layerIds), fresh = d.layers.filter((l) => ids.has(l.id) && l.visible && d.hasContent(l.id, d.frames[start].id));
    const done = new Set(d.layers.filter((l) => !ids.has(l.id)).map((l) => l.id));
    const now = () => d.layers.filter((l) => done.has(l.id));
    sctx.drawImage(image(start, now()), 0, 0);
    go(start);
    for (const l of fresh) {
      done.add(l.id);
      await paint(image(start, now()), Math.max(300, 2400 / fresh.length));
    }
    for (let k = 1; k < Math.min(n, PEN_FRAMES); k++) {
      go(start + k);
      await paint(image(start + k, d.layers), 320);
    }
    const left = n - PEN_FRAMES, by = Math.max(1, Math.ceil(left / FLIP_FRAMES));
    for (let k = PEN_FRAMES; k < n; k += by) {
      go(start + k);
      sctx.clearRect(0, 0, W, H);
      sctx.drawImage(image(start + k, d.layers), 0, 0);
      await wait(50);
    }
  } catch (e) {
    if (e !== STOP) console.error(e); // simple mise en scène : le dessin, lui, est bon
  } finally {
    removeEventListener('pointerdown', stop, true);
    removeEventListener('keydown', stop, true);
    app.reveal = null;
    if (app.doc === d && app.frameIndex === shown && back < d.frames.length) app.frameIndex = back;
    refreshUI();
    requestRender();
  }
}
