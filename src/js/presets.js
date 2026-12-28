// Presets : une bibliothèque de scènes réutilisables.
//  - un « fond » (décor) : on clique, il apparaît sur un nouveau calque tout en bas
//  - un « élément » (personnage, objet) : il apparaît sur un nouveau calque, prêt à être placé
// On enregistre une sélection, un calque ou toute l'image (clic droit sur le dessin, ou onglet Presets).
import { app, curLayer, curFrame, refreshUI, store } from './state.js';
import { newId } from './doc.js';
import { structural } from './history.js';
import { requestRender } from './view.js';
import { commitFloating, selCrop, selectedShapes, setTool } from './tools.js';
import { compositeFrame, drawShape, bbox, getImage } from './render.js';
import { toast, form, confirmDialog } from './dialogs.js';
import { makeCanvas, ctx2d, loadImage } from './util.js';

// Rangement : une petite base IndexedDB (bien plus de place que le stockage local, utile pour les
// scènes à plusieurs calques et plusieurs frames). On garde une copie en mémoire pour l'affichage.
const KEY = 'presets';
let cache = store(KEY) || [];
let db = null;
const openDb = () => new Promise((ok, ko) => {
  const r = indexedDB.open('animotion', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
});
// La liste ne garde que le léger (nom, miniature, taille…) : le contenu (images de toutes les frames,
// traits) est rangé à part sous « preset:<id> » et chargé seulement quand on ajoute le preset.
// Avant, toute la bibliothèque restait en mémoire et était réécrite d'un bloc à chaque changement :
// avec de grosses scènes, le ruban et la bibliothèque faisaient ramer tout le PC.
const HEAVY = (id) => 'preset:' + id;
const dbGet = (k) => new Promise((ok) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); });
const dbPut = (k, v) => new Promise((ok, ko) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(true); t.onerror = () => ko(t.error); });
const dbDel = (k) => new Promise((ok) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = t.onerror = () => ok(true); });
const hasHeavy = (p) => 'png' in p || 'shapes' in p || !!p.scene?.layers?.some((l) => 'cels' in l);
/** Sépare un preset en partie légère (liste) et contenu (rangé à part) */
function splitPreset(p) {
  const meta = { ...p }, heavy = {};
  if ('png' in p) { heavy.png = p.png; delete meta.png; }
  if ('shapes' in p) { heavy.shapes = p.shapes; delete meta.shapes; }
  if (p.scene?.layers?.some((l) => 'cels' in l)) {
    heavy.cels = p.scene.layers.map((l) => l.cels);
    meta.scene = { ...p.scene, layers: p.scene.layers.map(({ cels, ...l }) => l) };
  }
  return [meta, heavy];
}
/** Le preset complet (avec son contenu), prêt à être ajouté au dessin ; null s'il est introuvable */
export async function fullPreset(p) {
  if (!db || hasHeavy(p)) return p;
  const h = await dbGet(HEAVY(p.id));
  if (!h) return null;
  const f = { ...p };
  if (h.png) f.png = h.png;
  if (h.shapes) f.shapes = h.shapes;
  if (h.cels) f.scene = { ...p.scene, layers: p.scene.layers.map((l, i) => ({ ...l, cels: h.cels[i] || [] })) };
  return f;
}
export const presetsReady = (async () => {
  try {
    db = await openDb();
    const saved = await dbGet(KEY);
    let list = Array.isArray(saved) ? saved : cache; // anciens presets (stockage local) → base
    if (list.some(hasHeavy)) {
      // rangement à l'ancienne (tout dans la liste) : on range le contenu à part, une fois pour toutes
      const metas = [];
      for (const p of list) {
        if (!hasHeavy(p)) { metas.push(p); continue; }
        const [m, h] = splitPreset(p);
        await dbPut(HEAVY(p.id), h);
        metas.push(m);
      }
      list = metas;
      await writeDb(list);
    } else if (!Array.isArray(saved) && list.length) await writeDb(list);
    cache = list;
    version++;
    try { localStorage.removeItem('animotion.' + KEY); } catch {}
    setTimeout(() => presetListeners.forEach((fn) => fn()));
    refreshUI();
  } catch { db = null; }
})();
function writeDb(list) {
  return dbPut(KEY, list);
}
export const getPresets = () => cache;
/** Change à chaque modification de la liste (le ruban ne redessine ses vignettes que dans ce cas) */
let version = 0;
export const presetsVersion = () => version;
/** Pour se tenir au courant des changements (la bibliothèque ouverte se redessine) */
export const presetListeners = new Set();
function savePresets(list) {
  cache = list;
  version++;
  setTimeout(() => presetListeners.forEach((fn) => fn()));
  if (db) {
    writeDb(list).catch(() => toast('Impossible d’enregistrer les presets (plus de place sur le disque ?)', 'error', 6000));
    return true;
  }
  try {
    localStorage.setItem('animotion.' + KEY, JSON.stringify(list));
    return true;
  } catch {
    toast('Plus de place pour les presets : supprimes-en quelques-uns (clic droit › Supprimer)', 'error', 6000);
    return false;
  }
}
export const KIND_LABEL = { fond: 'Fond', element: 'Élément' };

// ------------------------------------------------------------------ capture
/** Rectangle des pixels non transparents d'un canvas (null si vide) */
function contentBox(c) {
  const { width: w, height: h } = c, d = ctx2d(c).getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
function crop(c, b) {
  const o = makeCanvas(b.w, b.h);
  ctx2d(o).drawImage(c, -b.x, -b.y);
  return o;
}
function shapesBox(shapes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes) {
    const b = bbox(s);
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return { x: Math.floor(x0), y: Math.floor(y0), w: Math.max(1, Math.ceil(x1 - x0)), h: Math.max(1, Math.ceil(y1 - y0)) };
}
/** Traits vectoriels → image (pour un aperçu, ou pour les coller dans un dessin pixel art) */
function rasterize(shapes, b, scale = 1) {
  const c = makeCanvas(Math.max(1, Math.ceil(b.w * scale)), Math.max(1, Math.ceil(b.h * scale)));
  const x = ctx2d(c);
  x.scale(scale, scale);
  x.translate(-b.x, -b.y);
  for (const s of shapes) drawShape(x, s);
  return c;
}
function thumbOf(c) {
  const k = Math.min(1, 96 / Math.max(c.width, c.height)), t = makeCanvas(Math.max(1, Math.round(c.width * k)), Math.max(1, Math.round(c.height * k)));
  const x = ctx2d(t);
  x.imageSmoothingEnabled = app.mode !== 'pixel';
  x.drawImage(c, 0, 0, t.width, t.height);
  return t.toDataURL();
}

/** Ce qu'on peut enregistrer : 'selection' | 'layer' | 'frame' */
export function canCapture(src) {
  if (!app.doc) return false;
  if (src === 'selection') return app.mode === 'pixel' ? !!(app.floating || app.sel) : selectedShapes().length > 0;
  return true;
}
/** PNG encodé hors du fil principal (toBlob), pour ne pas figer l'appli */
const pngAsync = (c) => new Promise((ok, ko) => c.toBlob((blob) => {
  if (!blob) return ko(new Error('PNG'));
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => ko(r.error);
  r.readAsDataURL(blob);
}, 'image/png'));
const breathe = () => new Promise((ok) => setTimeout(ok, 0));

/** Toute l'image : un mini-projet avec tous ses calques (séparés) et toutes ses frames */
async function captureScene() {
  const d = app.doc, F = d.frames.length;
  if (d.mode === 'pixel') {
    const todo = [];
    for (const l of d.layers) for (const f of d.frames) if (d.hasContent(l.id, f.id)) todo.push([l, f]);
    // gros projet : on montre l'avancement, et l'appli reste utilisable pendant l'enregistrement
    const big = todo.length > 24 || todo.length * d.width * d.height > 40e6;
    let shown = 0;
    const progress = (k, n, what) => {
      if (!big || Date.now() - shown < 700) return;
      shown = Date.now();
      toast(`${what} ${k} / ${n}…`, 'info', 1200);
    };
    // rectangle commun à tous les calques et toutes les frames (les calques restent alignés)
    let box = null, k = 0;
    for (const [l, f] of todo) {
      const b = contentBox(d.getCel(l.id, f.id));
      if (++k % 4 === 0) { progress(k, todo.length, 'Préparation de la scène :'); await breathe(); }
      if (!b) continue;
      box = box ? { x0: Math.min(box.x0, b.x), y0: Math.min(box.y0, b.y), x1: Math.max(box.x1, b.x + b.w), y1: Math.max(box.y1, b.y + b.h) } : { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
    }
    if (!box) return null;
    const b = { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 };
    const layers = [];
    k = 0;
    for (const l of d.layers) {
      const cels = [];
      for (const f of d.frames) {
        if (!d.hasContent(l.id, f.id)) { cels.push(null); continue; }
        cels.push(await pngAsync(crop(d.getCel(l.id, f.id), b)));
        progress(++k, todo.length, 'Enregistrement de la scène : image');
      }
      if (cels.some(Boolean)) layers.push({ name: l.name, opacity: l.opacity, visible: l.visible, cels });
    }
    const thumb = thumbOf(crop(compositeFrame(d, app.frameIndex, 1), b));
    return { mode: 'pixel', scene: { layers, frames: F, durations: d.frames.map((f) => f.duration) }, ...b, docW: d.width, docH: d.height, thumb };
  }
  const all = [];
  const layers = d.layers.map((l) => ({
    name: l.name, opacity: l.opacity, visible: l.visible,
    cels: d.frames.map((f) => { const sh = d.cels.get(d.key(l.id, f.id))?.shapes || []; all.push(...sh); return sh.length ? structuredClone(sh) : null; }),
  })).filter((l) => l.cels.some(Boolean));
  if (!all.length) return null;
  const b = shapesBox(all);
  const cur = d.layers.filter((l) => l.visible).flatMap((l) => d.cels.get(d.key(l.id, curFrame().id))?.shapes || []);
  return { mode: 'vector', scene: { layers, frames: F, durations: d.frames.map((f) => f.duration) }, ...b, docW: d.width, docH: d.height, thumb: thumbOf(rasterize(cur.length ? cur : all, b, Math.min(2, 96 / Math.max(b.w, b.h)))) };
}
async function capture(src) {
  const d = app.doc;
  if (src === 'frame') return captureScene();
  if (d.mode === 'pixel') {
    let c, b;
    if (src === 'selection') {
      if (app.floating) { c = app.floating.canvas; b = { x: app.floating.x, y: app.floating.y, w: c.width, h: c.height }; }
      else if (app.sel) { c = selCrop(app.allLayers ? compositeFrame(d, app.frameIndex, 1) : d.getCel(curLayer().id, curFrame().id), app.sel); b = { x: app.sel.x, y: app.sel.y, w: app.sel.w, h: app.sel.h }; }
      else return null;
      const inner = contentBox(c);
      if (!inner) return null;
      c = crop(c, inner);
      b = { x: b.x + inner.x, y: b.y + inner.y, w: inner.w, h: inner.h };
    } else {
      const full = src === 'layer' ? d.getCel(curLayer().id, curFrame().id) : compositeFrame(d, app.frameIndex, 1);
      b = contentBox(full);
      if (!b) return null;
      c = crop(full, b);
    }
    return { mode: 'pixel', png: c.toDataURL(), x: b.x, y: b.y, w: b.w, h: b.h, docW: d.width, docH: d.height, thumb: thumbOf(c) };
  }
  let shapes;
  if (src === 'selection') shapes = selectedShapes();
  else if (src === 'layer') shapes = d.getCel(curLayer().id, curFrame().id).shapes;
  else shapes = d.layers.filter((l) => l.visible).flatMap((l) => d.cels.get(d.key(l.id, curFrame().id))?.shapes || []);
  if (!shapes.length) return null;
  shapes = structuredClone(shapes);
  const b = shapesBox(shapes);
  return { mode: 'vector', shapes, ...b, docW: d.width, docH: d.height, thumb: thumbOf(rasterize(shapes, b, Math.min(2, 96 / Math.max(b.w, b.h)))) };
}

const SRC_LABEL = { selection: 'la sélection', layer: 'le calque', frame: 'toute l’image (tous les calques et toutes les frames)' };
/** Enregistre la sélection, le calque ou toute l'image dans les presets (demande un nom et un type) */
export async function savePreset(src = 'selection') {
  if (!canCapture(src)) return toast(src === 'selection' ? 'Sélectionne d’abord quelque chose (Sélection, Baguette magique ou Pointeur)' : 'Il n’y a rien à enregistrer ici', 'warn');
  const n = getPresets().length + 1;
  const r = await form(`Enregistrer ${SRC_LABEL[src]} dans les presets`, [
    { name: 'name', label: 'Nom', value: src === 'selection' ? `Élément ${n}` : `Scène ${n}` },
    { name: 'kind', label: 'Type', type: 'select', value: src === 'selection' ? 'element' : 'fond', options: [['fond', 'Fond : s’ajoute sur un nouveau calque tout en bas'], ['element', 'Élément (personnage, objet) : à placer où tu veux']] },
  ], 'Enregistrer');
  if (!r) return;
  // capture après le choix du nom : une grosse scène s'enregistre pendant que l'appli reste utilisable
  let data = null;
  try { data = await capture(src); } catch { data = null; }
  if (!data) return toast(src === 'selection' ? 'Sélectionne d’abord quelque chose (Sélection, Baguette magique ou Pointeur)' : 'Il n’y a rien à enregistrer ici', 'warn');
  const p = storePreset(data, r.name, r.kind);
  if (p) toast(`« ${p.name} » est dans les presets : un clic pour le remettre`, 'ok');
}
function storePreset(data, name, kind) {
  const list = getPresets();
  const p = { id: newId(), name: (name || 'Preset').trim().slice(0, 40), kind: kind === 'element' ? 'element' : 'fond', created: Date.now(), ...data };
  if (db) {
    // le contenu part dans son propre tiroir ; la liste ne reçoit que la partie légère
    const [meta, heavy] = splitPreset(p);
    dbPut(HEAVY(p.id), heavy).catch(() => toast('Impossible d’enregistrer le preset (plus de place sur le disque ?)', 'error', 6000));
    list.unshift(meta);
  } else list.unshift(p);
  if (!savePresets(list)) return null;
  refreshUI();
  return p;
}
/** Sans fenêtre (pour Claude) : enregistre et renvoie le preset, ou null s'il n'y a rien à enregistrer */
export async function createPreset(src, name, kind) {
  const data = await capture(src);
  return data ? storePreset(data, name, kind || (src === 'selection' ? 'element' : 'fond')) : null;
}

// ------------------------------------------------------------------ insertion
/**
 * Remet un preset dans le dessin.
 * how : 'layer' (nouveau calque : tout en bas pour un fond, au-dessus pour un élément) | 'here' (calque actuel)
 */
export async function insertPreset(p, how = 'layer', allFrames = null) {
  const d = app.doc;
  if (!d) return;
  p = await fullPreset(p);
  if (!p) return toast('Le contenu de ce preset est introuvable', 'error');
  commitFloating();
  if (p.scene) return insertScene(p, how, allFrames);
  if (how === 'here' && curLayer().locked) return toast('Ce calque est verrouillé', 'warn');
  const asFond = p.kind === 'fond';
  // même position que dans le dessin d'origine si la taille est la même, sinon centré (fond : en haut à gauche)
  const same = p.docW === d.width && p.docH === d.height;
  const px0 = same ? p.x : asFond ? 0 : Math.round((d.width - p.w) / 2), py0 = same ? p.y : asFond ? 0 : Math.round((d.height - p.h) / 2);
  let img = null;
  if (p.mode === 'pixel') img = await loadImage(p.png);
  else if (d.mode === 'pixel') {
    // traits vectoriels dans un dessin pixel art : on attend les images éventuelles, puis on « pixellise »
    await Promise.all(p.shapes.filter((s) => s.img).map((s) => new Promise((ok) => { const im = getImage(s.img); im.complete ? ok() : (im.onload = im.onerror = ok); })));
    img = rasterize(p.shapes, p);
  }
  let target = null, newLayer = null, picked = null;
  structural(() => {
    if (how === 'layer') {
      const l = d.makeLayer((asFond ? 'Fond : ' : '') + p.name);
      const at = asFond ? 0 : app.layerIndex + 1;
      d.layers.splice(at, 0, l);
      newLayer = l;
      // un fond va tout en bas, mais on reste sur le calque où l'on dessinait
      app.layerIndex = asFond ? app.layerIndex + 1 : at;
    }
    const L = newLayer || curLayer(), F = curFrame();
    if (d.mode === 'pixel') {
      if (asFond || how === 'here') {
        const c = ctx2d(d.getCel(L.id, F.id));
        c.imageSmoothingEnabled = false;
        c.drawImage(img, px0, py0);
        d.updateFlag(L.id, F.id);
      } else target = { L, F };
    } else {
      const cel = d.getCel(L.id, F.id);
      let shapes;
      if (p.mode === 'vector') {
        const dx = px0 - p.x, dy = py0 - p.y;
        shapes = structuredClone(p.shapes).map((s) => ({ ...s, id: newId(), pts: s.pts.map(([x, y]) => [x + dx, y + dy]) }));
      } else {
        const { x, y, w, h } = { x: px0, y: py0, w: p.w, h: p.h };
        shapes = [{ id: newId(), img: p.png, iw: p.w, ih: p.h, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] }];
      }
      cel.shapes.push(...shapes);
      if (!asFond) picked = shapes.map((s) => s.id);
    }
  });
  // élément en pixel art : il arrive « flottant », on le place avec le Pointeur puis on clique ailleurs
  if (target) {
    const cel = d.getCel(target.L.id, target.F.id), before = ctx2d(cel).getImageData(0, 0, d.width, d.height);
    const c = makeCanvas(img.width, img.height);
    ctx2d(c).drawImage(img, 0, 0);
    app.floating = { canvas: c, x: px0, y: py0, before, layerId: target.L.id, frameId: target.F.id, mask: null, sel0: app.sel };
    app.sel = { x: px0, y: py0, w: c.width, h: c.height };
  }
  if (!asFond) setTool('pointer');
  if (picked) app.vsel = new Set(picked);
  requestRender();
  refreshUI();
  toast(asFond ? `Fond « ${p.name} » ajouté sur son calque` : `« ${p.name} » ajouté : déplace-le avec le Pointeur`, 'ok');
}

/** Description courte d'un preset (pour les menus et les cartes) */
export function presetInfo(p) {
  if (!p.scene) return '';
  const L = p.scene.layers.length, F = p.scene.frames;
  return `${L} calque${L > 1 ? 's' : ''}${F > 1 ? ` · ${F} frames` : ''}`;
}

/**
 * Une scène (mini-projet) : chaque calque est recréé dans le projet.
 * Une seule frame : sur toutes les frames (fond) ou la frame actuelle (élément), sauf choix contraire ;
 * plusieurs frames : à partir de la frame actuelle, en ajoutant des frames si besoin.
 * how 'here' : tout est fusionné dans le calque actuel.
 */
async function insertScene(p, how, allFrames) {
  const d = app.doc, sc = p.scene, F = sc.frames, asFond = p.kind === 'fond';
  if (how === 'here' && curLayer().locked) return toast('Ce calque est verrouillé', 'warn');
  const same = p.docW === d.width && p.docH === d.height;
  const px0 = same ? p.x : asFond ? 0 : Math.round((d.width - p.w) / 2), py0 = same ? p.y : asFond ? 0 : Math.round((d.height - p.h) / 2);
  // images prêtes à poser : cels[calque][frame] = image (pixel) ou traits (vectoriel)
  const cels = await Promise.all(sc.layers.map((l) => Promise.all(l.cels.map(async (c) => {
    if (!c) return null;
    if (p.mode === 'pixel') return d.mode === 'pixel' ? loadImage(c) : c;
    if (d.mode === 'vector') return c;
    await Promise.all(c.filter((s) => s.img).map((s) => new Promise((ok) => { const im = getImage(s.img); im.complete ? ok() : (im.onload = im.onerror = ok); })));
    return rasterize(c, p);
  }))));
  const cur = app.frameIndex;
  const spread = F === 1 && (allFrames ?? asFond);
  const made = [];
  structural(() => {
    // frames visées
    let targets;
    if (F === 1) targets = spread ? d.frames.map((_, i) => i) : [cur];
    else {
      while (d.frames.length < cur + F) d.frames.push(d.makeFrame(sc.durations?.[d.frames.length - cur] ?? null));
      targets = Array.from({ length: F }, (_, k) => cur + k);
    }
    // calques : du bas vers le haut, en bas du projet pour un fond, au-dessus du calque actuel sinon
    const base = app.layerIndex;
    const layers = how === 'here' ? sc.layers.map(() => curLayer()) : sc.layers.map((l, i) => {
      const nl = { ...d.makeLayer(`${p.name} · ${l.name}`), opacity: l.opacity ?? 1, visible: l.visible !== false };
      d.layers.splice(asFond ? i : base + 1 + i, 0, nl);
      made.push(nl);
      return nl;
    });
    if (how !== 'here') app.layerIndex = asFond ? base + sc.layers.length : base + sc.layers.length;
    sc.layers.forEach((l, li) => {
      const L = layers[li];
      targets.forEach((fi, k) => {
        const src = cels[li][F === 1 ? 0 : k];
        if (!src) return;
        const fr = d.frames[fi];
        if (d.mode === 'pixel') {
          const c = ctx2d(d.getCel(L.id, fr.id));
          c.imageSmoothingEnabled = false;
          c.drawImage(src, px0, py0);
          d.updateFlag(L.id, fr.id);
        } else {
          const cel = d.getCel(L.id, fr.id);
          if (p.mode === 'vector') {
            const dx = px0 - p.x, dy = py0 - p.y;
            cel.shapes.push(...structuredClone(src).map((s) => ({ ...s, id: newId(), pts: s.pts.map(([x, y]) => [x + dx, y + dy]) })));
          } else cel.shapes.push({ id: newId(), img: src, iw: p.w, ih: p.h, pts: [[px0, py0], [px0 + p.w, py0], [px0 + p.w, py0 + p.h], [px0, py0 + p.h]] });
        }
      });
    });
  });
  requestRender();
  refreshUI();
  const where = F > 1 ? `sur ${F} frames à partir de la frame ${cur + 1}` : spread ? 'sur toutes les frames' : 'sur cette frame';
  toast(`« ${p.name} » ajouté : ${how === 'here' ? 'dans le calque actuel' : `${made.length} calque${made.length > 1 ? 's' : ''}`}, ${where}`, 'ok', 5000);
}

// ------------------------------------------------------------------ gestion
export async function renamePreset(id) {
  const list = getPresets(), p = list.find((x) => x.id === id);
  if (!p) return;
  const r = await form('Renommer le preset', [{ name: 'name', label: 'Nom', value: p.name }], 'Renommer');
  if (!r || !r.name.trim()) return;
  p.name = r.name.trim().slice(0, 40);
  if (savePresets(list)) refreshUI();
}
export function toggleKind(id) {
  const list = getPresets(), p = list.find((x) => x.id === id);
  if (!p) return;
  p.kind = p.kind === 'fond' ? 'element' : 'fond';
  if (savePresets(list)) { refreshUI(); toast(`« ${p.name} » est maintenant un ${p.kind === 'fond' ? 'fond' : 'élément'}`); }
}
export async function deletePreset(id) {
  const list = getPresets(), p = list.find((x) => x.id === id);
  if (!p) return;
  if (!(await confirmDialog('Supprimer le preset', `« ${p.name} » sera supprimé de la bibliothèque.`, 'Supprimer', true))) return;
  if (savePresets(list.filter((x) => x.id !== id))) refreshUI();
  if (db) dbDel(HEAVY(id));
}
/** Sans confirmation (pour Claude) */
export function removePreset(id) {
  const list = getPresets(), p = list.find((x) => x.id === id);
  if (!p) return false;
  savePresets(list.filter((x) => x.id !== id));
  if (db) dbDel(HEAVY(id));
  refreshUI();
  return true;
}
export function movePreset(id, dir) {
  const list = getPresets(), i = list.findIndex((x) => x.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  if (savePresets(list)) refreshUI();
}

/** Menu clic droit d'un preset */
export function presetMenuItems(p) {
  const fond = p.kind === 'fond';
  if (p.scene) {
    const F = p.scene.frames;
    return [
      ...(F === 1 ? [
        { label: 'Ajouter sur toutes les frames', icon: 'layers', act: () => insertPreset(p, 'layer', true) },
        { label: 'Ajouter sur la frame actuelle', icon: 'layerAdd', act: () => insertPreset(p, 'layer', false) },
      ] : [{ label: `Ajouter (${F} frames, à partir d’ici)`, icon: 'film', act: () => insertPreset(p, 'layer') }]),
      { label: 'Fusionner dans le calque actuel', icon: 'paste', act: () => insertPreset(p, 'here') },
      '-',
      { label: 'Renommer…', icon: 'rename', act: () => renamePreset(p.id) },
      { label: fond ? 'Placer au-dessus (élément)' : 'Placer en dessous (fond)', icon: fond ? 'smile' : 'image', act: () => toggleKind(p.id) },
      { label: 'Déplacer vers la gauche', icon: 'left', act: () => movePreset(p.id, -1) },
      { label: 'Déplacer vers la droite', icon: 'right', act: () => movePreset(p.id, 1) },
      '-',
      { label: 'Supprimer', icon: 'trash', danger: true, act: () => deletePreset(p.id) },
    ];
  }
  return [
    { label: fond ? 'Ajouter le fond (nouveau calque en bas)' : 'Ajouter sur un nouveau calque', icon: 'layerAdd', act: () => insertPreset(p, 'layer') },
    { label: 'Coller dans le calque actuel', icon: 'paste', act: () => insertPreset(p, 'here') },
    '-',
    { label: 'Renommer…', icon: 'rename', act: () => renamePreset(p.id) },
    { label: fond ? 'Changer en élément' : 'Changer en fond', icon: fond ? 'smile' : 'image', act: () => toggleKind(p.id) },
    { label: 'Déplacer vers la gauche', icon: 'left', act: () => movePreset(p.id, -1) },
    { label: 'Déplacer vers la droite', icon: 'right', act: () => movePreset(p.id, 1) },
    '-',
    { label: 'Supprimer', icon: 'trash', danger: true, act: () => deletePreset(p.id) },
  ];
}
