import { app, curLayer, curFrame, refreshUI, emit, store, markDirty, hooks, montageOpen } from './state.js';
import { Doc, newId, TAG_COLORS } from './doc.js';
import { structural, clearHistory } from './history.js';
import { requestRender, fitView, fitTiles } from './view.js';
import { commitFloating, applyToSelection, setTool } from './tools.js';
import { toast, form, modal, confirmDialog, progress } from './dialogs.js';
import { saveFile, openFile, readPath, isTauri, setWindowTitle, logActivity } from './platform.js';
import { ctx2d, makeCanvas, hexToRgba, loadImage, bytesToDataURL, mimeFromName, baseName, normalizeHex, parseLooseJSON } from './util.js';
import { PALETTES, SIZE_PRESETS } from './palettes.js';
import { showStart, hideStart } from './start.js';
import { maybeTour } from './tour.js';
import { clearRecovery } from './recovery.js';

// ------------------------------------------------------------ Couleurs
export function setColor(hex, secondary = false) {
  hex = hex === 'transparent' ? 'transparent' : normalizeHex(hex);
  if (!hex) return;
  if (secondary) app.color2 = hex;
  else {
    app.color = hex;
    applyToSelection('stroke', hex);
  }
  refreshUI();
}
export function swapColors() {
  [app.color, app.color2] = [app.color2, app.color];
  refreshUI();
}
export function recentColor(hex) {
  app.recentColors = [hex, ...app.recentColors.filter((c) => c !== hex)].slice(0, 16);
  refreshUI();
}
export function loadPalette(name) {
  const p = PALETTES[name] || customPalettes().find((x) => x.name === name);
  if (!p) return;
  app.palette = [...p.colors];
  app.paletteName = name;
  app.color = p.colors[Math.min(p.colors.length - 1, 2)];
  refreshUI();
  toast(`Palette « ${name} » chargée`);
}
export function addToPalette(hex = app.color) {
  if (app.palette.includes(hex)) return toast('Cette couleur est déjà dans la palette');
  app.palette.push(hex);
  refreshUI();
}
export function removeFromPalette(hex) {
  app.palette = app.palette.filter((c) => c !== hex);
  refreshUI();
}
export function setSize(v) {
  if (app.mode === 'pixel') app.pixelSize = Math.max(1, Math.min(64, Math.round(v)));
  else {
    app.vectorSize = Math.max(0.5, Math.min(200, v));
    applyToSelection('width', app.vectorSize);
  }
  requestRender();
}

// ------------------------------------------------------------ Navigation
export function setFrame(i) {
  const n = app.doc.frames.length;
  i = Math.max(0, Math.min(n - 1, i));
  if (i === app.frameIndex) return;
  commitFloating();
  app.frameIndex = i;
  app.vsel.clear();
  requestRender();
  refreshUI();
}
export function setLayer(i) {
  i = Math.max(0, Math.min(app.doc.layers.length - 1, i));
  if (i === app.layerIndex && !app.allLayers) return;
  commitFloating();
  app.allLayers = false;
  app.layerIndex = i;
  app.vsel.clear();
  requestRender();
  refreshUI();
}

/** Calque « Tout » : sélectionner, déplacer, couper… sur tous les calques à la fois */
export function setAllLayers(on = true) {
  if (app.mode !== 'pixel' || !!app.allLayers === on) return;
  commitFloating();
  app.allLayers = on;
  app.vsel.clear();
  if (on && !isSelToolName(app.tool)) setTool('select');
  requestRender();
  refreshUI();
}
const isSelToolName = (t) => t === 'select' || t === 'pointer' || t === 'wand' || t === 'lasso';

// ------------------------------------------------------------ Calques
export function addLayer() {
  structural(() => {
    const d = app.doc;
    const l = d.makeLayer('Calque ' + (d.layers.length + 1));
    d.layers.splice(app.layerIndex + 1, 0, l);
    app.layerIndex++;
  });
}
export function duplicateLayer() {
  structural(() => {
    const d = app.doc;
    const src = curLayer();
    const l = { ...structuredClone(src), id: newId(), name: src.name + ' (copie)' };
    for (const f of d.frames) {
      const c = d.cels.get(d.key(src.id, f.id));
      if (c) {
        d.cels.set(d.key(l.id, f.id), d.copyCel(c));
        d.flags.set(d.key(l.id, f.id), d.flags.get(d.key(src.id, f.id)));
      }
    }
    d.layers.splice(app.layerIndex + 1, 0, l);
    app.layerIndex++;
  });
}
export function deleteLayer() {
  if (app.doc.layers.length < 2) return toast('Il faut garder au moins un calque');
  structural(() => {
    const d = app.doc;
    d.removeCels({ layerId: curLayer().id });
    d.layers.splice(app.layerIndex, 1);
    app.layerIndex = Math.max(0, app.layerIndex - 1);
  });
}
export function mergeDown() {
  if (app.layerIndex === 0) return toast('Aucun calque en dessous pour fusionner');
  structural(() => {
    const d = app.doc;
    const top = curLayer(), bottom = d.layers[app.layerIndex - 1];
    for (const f of d.frames) {
      const src = d.cels.get(d.key(top.id, f.id));
      if (!src) continue;
      const dst = d.getCel(bottom.id, f.id);
      if (d.mode === 'pixel') {
        const x = ctx2d(dst);
        x.save();
        x.globalAlpha = top.opacity;
        // le mode de fusion du calque du dessus est appliqué pour de bon
        if (top.blend && top.blend !== 'normal') x.globalCompositeOperation = top.blend;
        x.drawImage(src, 0, 0);
        x.restore();
        d.updateFlag(bottom.id, f.id);
      } else dst.shapes.push(...structuredClone(src.shapes));
    }
    d.removeCels({ layerId: top.id });
    d.layers.splice(app.layerIndex, 1);
    app.layerIndex--;
  });
}
export function moveLayer(dir) {
  const i = app.layerIndex, j = i + dir;
  if (j < 0 || j >= app.doc.layers.length) return;
  structural(() => {
    const L = app.doc.layers;
    [L[i], L[j]] = [L[j], L[i]];
    app.layerIndex = j;
  });
}
export async function renameLayer(i = app.layerIndex) {
  const l = app.doc.layers[i];
  const r = await form('Renommer le calque', [{ name: 'name', label: 'Nom', value: l.name }], 'Renommer');
  if (!r || !r.name.trim()) return;
  structural(() => {
    app.doc.layers[i].name = r.name.trim().slice(0, 40);
  });
}
export function toggleLayerProp(i, prop) {
  structural(() => {
    const l = app.doc.layers[i];
    l[prop] = !l[prop];
  });
}
export function setLayerBlend(mode, i = app.layerIndex) {
  structural(() => {
    const l = app.doc.layers[i];
    if (!mode || mode === 'normal') delete l.blend;
    else l.blend = mode;
  });
}
export function setLayerOpacity(v, final = false) {
  curLayer().opacity = Math.max(0, Math.min(1, v));
  markDirty();
  requestRender();
  if (final) refreshUI();
}

// ------------------------------------------------------------ Frames
export function addFrame() {
  structural(() => {
    app.doc.frames.splice(app.frameIndex + 1, 0, app.doc.makeFrame());
    app.frameIndex++;
  });
}
export function duplicateFrame() {
  structural(() => {
    const d = app.doc;
    const src = curFrame();
    const f = d.makeFrame(src.duration);
    for (const l of d.layers) {
      const c = d.cels.get(d.key(l.id, src.id));
      if (c) {
        d.cels.set(d.key(l.id, f.id), d.copyCel(c));
        d.flags.set(d.key(l.id, f.id), d.flags.get(d.key(l.id, src.id)));
      }
    }
    d.frames.splice(app.frameIndex + 1, 0, f);
    app.frameIndex++;
  });
}
export function deleteFrame() {
  if (app.doc.frames.length < 2) return toast('Il faut garder au moins une frame');
  structural(() => {
    const d = app.doc;
    fixTagsBeforeDelete(d, app.frameIndex);
    d.removeCels({ frameId: curFrame().id });
    d.frames.splice(app.frameIndex, 1);
    app.frameIndex = Math.min(app.frameIndex, d.frames.length - 1);
  });
}
export function moveFrame(dir) {
  const i = app.frameIndex, j = i + dir;
  if (j < 0 || j >= app.doc.frames.length) return;
  structural(() => {
    const F = app.doc.frames;
    [F[i], F[j]] = [F[j], F[i]];
    app.frameIndex = j;
  });
}
export async function setFrameDuration(i = app.frameIndex) {
  const f = app.doc.frames[i];
  const r = await form(`Durée de la frame ${i + 1}`, [
    { name: 'ms', label: 'Durée en millisecondes (vide = automatique selon les FPS)', type: 'number', value: f.duration ?? '', min: 10, max: 60000, placeholder: Math.round(1000 / app.doc.fps) + ' (auto)' },
  ], 'Appliquer');
  if (!r) return;
  structural(() => {
    app.doc.frames[i].duration = r.ms ? Math.max(10, Math.round(r.ms)) : null;
  });
}
export function setFps(v) {
  v = Math.max(1, Math.min(60, Math.round(v) || 12));
  if (v === app.doc.fps) return;
  structural(() => {
    app.doc.fps = v;
  });
}

// ------------------------------------------------------------ Lecture
let raf = null, last = 0, acc = 0, dir = 1;
export function togglePlay() {
  if (app.playing) stopPlay();
  else startPlay();
}
export function startPlay() {
  if (app.doc.frames.length < 2) return toast('Ajoute au moins 2 frames pour lancer l’animation');
  // un tag choisi : la lecture boucle sur ses frames
  const r = playRange();
  if (app.frameIndex < r[0] || app.frameIndex > r[1]) app.frameIndex = r[0];
  commitFloating();
  app.playing = true;
  last = performance.now();
  acc = 0;
  dir = 1;
  raf = requestAnimationFrame(tick);
  refreshUI();
  requestRender();
}
export function stopPlay() {
  if (!app.playing) return;
  app.playing = false;
  cancelAnimationFrame(raf);
  refreshUI();
  requestRender();
}
/** Frames lues : tout, ou seulement celles du tag choisi */
function playRange() {
  const d = app.doc, t = app.playTag && d.tags?.find((x) => x.id === app.playTag), r = t && d.tagRange(t);
  return r || [0, d.frames.length - 1];
}
function tick(t) {
  acc += t - last;
  last = t;
  const [lo, hi] = playRange();
  let guard = 0;
  while (acc >= app.doc.duration(app.frameIndex) && guard++ < 100) {
    acc -= app.doc.duration(app.frameIndex);
    let i = app.frameIndex;
    if (i < lo || i > hi) i = lo - 1;
    if (app.playMode === 'pingpong') {
      if (i + dir < lo || i + dir > hi) dir = -dir;
      i += dir;
    } else if (app.playMode === 'once') {
      if (i >= hi) return stopPlay();
      i++;
    } else i = i + 1 > hi ? lo : i + 1;
    app.frameIndex = Math.max(lo, Math.min(hi, i));
    emit('frame');
  }
  requestRender();
  raf = requestAnimationFrame(tick);
}

// ------------------------------------------------------------ Projet / fichiers
export function updateTitle() {
  if (montageOpen()) return; // le montage gère son propre titre
  const name = app.doc ? app.fileName + (app.dirty ? ' •' : '') + ' — Animotion' : 'Animotion';
  setWindowTitle(name);
}

export function setDoc(doc, meta = {}) {
  if (montageOpen()) hooks.montage.close(true);
  logActivity(`Projet ouvert : ${meta.name || 'Sans titre'} (${doc.mode}, ${doc.width}×${doc.height}, ${doc.frames.length} frames, ${doc.layers.length} calques)`);
  stopPlay();
  app.doc = doc;
  app.playTag = null;
  app.mode = doc.mode;
  app.layerIndex = doc.layers.length - 1;
  app.frameIndex = 0;
  app.tool = doc.mode === 'pixel' ? 'pencil' : 'brush';
  app.sel = null;
  app.floating = null;
  app.allLayers = false;
  app.vsel.clear();
  app.filePath = meta.path || null;
  app.fileName = meta.name || 'Sans titre';
  app.dirty = false;
  app.render.scale = doc.mode === 'pixel' ? (doc.width <= 64 ? 8 : doc.width <= 256 ? 4 : 1) : 1;
  app.gridMajor = doc.mode === 'pixel' ? (doc.width <= 64 ? 8 : 16) : 8;
  // grille : affichée par défaut en pixel art, masquée en dessin (chaque mode garde son réglage)
  app.showGrid = store('showGrid.' + doc.mode) ?? doc.mode === 'pixel';
  clearHistory();
  hideStart();
  fitView();
  refreshUI();
  requestRender();
  updateTitle();
  maybeTour(doc.mode); // première fois dans ce mode : visite guidée
}

export function createProject(mode, w, h, fps) {
  setDoc(Doc.create(mode, w, h, fps));
  toast(mode === 'pixel' ? `Nouvelle grille ${w} × ${h} prête, à tes pixels !` : `Nouveau dessin ${w} × ${h}, à tes crayons !`);
}

export async function confirmLoseChanges() {
  if (!app.doc || !app.dirty) return true;
  const c = await modal({
    title: 'Modifications non enregistrées',
    content: `<p>Le projet <b>${app.fileName.replace(/[<>&]/g, '')}</b> a des modifications non enregistrées.</p>`,
    buttons: [
      { label: 'Annuler', value: null },
      { label: 'Ne pas enregistrer', value: 'discard', danger: true },
      { label: 'Enregistrer', value: 'save', primary: true },
    ],
  });
  if (c === 'save') return saveProject();
  if (c === 'discard') {
    await clearRecovery();
    app.dirty = false; // modifications abandonnées
    return true;
  }
  return false;
}

const saveCache = new WeakMap(); // images déjà encodées (les cels pas modifiées ne sont pas réencodées)

export async function newProject() {
  if (!(await confirmLoseChanges())) return;
  showStart(true);
}

export async function saveProject(as = false, explicitPath = null) {
  commitFloating();
  // encodage des images en arrière-plan, une à une : l'appli ne se fige pas sur les gros projets
  const big = app.doc.mode === 'pixel' && app.doc.cels.size > 60;
  const pr = big ? progress('Enregistrement…') : null;
  let json;
  try {
    json = JSON.stringify(app.doc.mode === 'pixel' ? await app.doc.serializeAsync(saveCache, (q) => pr?.set(q, 'Préparation des images…')) : app.doc.serialize());
  } finally {
    pr?.close();
  }
  const bytes = new TextEncoder().encode(json);
  try {
    const path = await saveFile(bytes, (app.fileName || 'animation') + '.animo', [{ name: 'Projet Animotion', extensions: ['animo'] }], explicitPath || (as ? null : app.filePath));
    if (!path) return false;
    if (isTauri) {
      app.filePath = path;
      addRecent(path);
    }
    app.fileName = baseName(path).replace(/\.animo$/i, '');
    app.dirty = false;
    await clearRecovery();
    updateTitle();
    refreshUI();
    toast('Projet enregistré', 'ok');
    return true;
  } catch (err) {
    toast('Échec de l’enregistrement : ' + (err.message || err), 'error', 5000);
    return false;
  }
}

/** Ouvre un projet à partir de texte collé (ex. réponse de Claude). Renvoie un message d'erreur ou null. */
export async function openProjectText(text, name = 'Animation de Claude') {
  let doc;
  try {
    doc = await Doc.load(parseLooseJSON(text));
  } catch (e) {
    return e.message || String(e);
  }
  if (!(await confirmLoseChanges())) return null;
  setDoc(doc, { name });
  app.dirty = true;
  refreshUI();
  toast('Animation chargée ! Pense à l’enregistrer (Ctrl+S)', 'ok', 5000);
  return null;
}

export async function openProjectBytes(file) {
  return openProject(null, file);
}

export async function openProject(path = null, given = null) {
  if (!(await confirmLoseChanges())) return;
  try {
    const f = given || (path ? await readPath(path) : await openFile([{ name: 'Projet Animotion', extensions: ['animo'] }]));
    if (!f) return;
    const obj = parseLooseJSON(new TextDecoder().decode(f.bytes));
    const name = f.name.replace(/\.animo$/i, '');
    if (obj?.mode === 'montage') {
      const { openMontage } = await import('./montage/index.js');
      if ((await openMontage(obj, { path: f.path, name })) && f.path) addRecent(f.path);
      return;
    }
    if (montageOpen() && !(await hooks.montage.close())) return;
    const doc = await Doc.load(obj);
    setDoc(doc, { path: f.path, name });
    if (f.path) addRecent(f.path);
    toast('Projet ouvert', 'ok');
  } catch (err) {
    if (path) removeRecent(path);
    toast('Impossible d’ouvrir : ' + (err.message || err), 'error', 5000);
  }
}

export const getRecents = () => (store('recent') || []).filter(Boolean);
export function addRecent(path) {
  store('recent', [path, ...getRecents().filter((p) => p !== path)].slice(0, 8));
}
function removeRecent(path) {
  store('recent', getRecents().filter((p) => p !== path));
  refreshUI();
}

// ------------------------------------------------------------ Import
const IMG_FILTERS = [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }];

async function pickImage(given = null) {
  const f = given || (await openFile(IMG_FILTERS));
  if (!f) return null;
  const url = await bytesToDataURL(f.bytes, mimeFromName(f.name));
  const img = await loadImage(url);
  return { img, url, name: f.name };
}

function imageShape(url, iw, ih, x, y, w, h) {
  return { id: newId(), img: url, iw, ih, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] };
}

export async function importImage(file = null) {
  commitFloating();
  if (curLayer().locked) return toast('Ce calque est verrouillé', 'warn');
  let res;
  try {
    res = await pickImage(file);
  } catch (e) {
    return toast(e.message, 'error');
  }
  if (!res) return;
  const { img, url } = res;
  const d = app.doc;
  let mode = 'keep';
  if (img.width > d.width || img.height > d.height) {
    mode = await modal({
      title: 'Image plus grande que le canevas',
      content: `<p>L’image fait ${img.width} × ${img.height}, le canevas ${d.width} × ${d.height}. Que veux-tu faire ?</p>`,
      buttons: [
        { label: 'Rogner', value: 'keep' },
        { label: 'Réduire l’image', value: 'fit' },
        { label: 'Agrandir le canevas', value: 'grow', primary: true },
      ],
    });
    if (!mode) return;
  }
  structural(() => {
    if (mode === 'grow') d.resize(Math.max(d.width, img.width), Math.max(d.height, img.height), 'topleft');
    let w = img.width, h = img.height;
    if (mode === 'fit') {
      const s = Math.min(d.width / w, d.height / h);
      w = Math.max(1, Math.round(w * s));
      h = Math.max(1, Math.round(h * s));
    }
    const x = Math.round((d.width - w) / 2), y = Math.round((d.height - h) / 2);
    const cel = d.getCel(curLayer().id, curFrame().id);
    if (d.mode === 'pixel') {
      const c = ctx2d(cel);
      c.imageSmoothingEnabled = false;
      c.drawImage(img, x, y, w, h);
      d.updateFlag(curLayer().id, curFrame().id);
    } else cel.shapes.push(imageShape(url, img.width, img.height, x, y, w, h));
  });
  if (mode === 'grow') fitView();
  toast('Image importée', 'ok');
}

export async function importSpritesheet() {
  commitFloating();
  if (curLayer().locked) return toast('Ce calque est verrouillé', 'warn');
  let res;
  try {
    res = await pickImage();
  } catch (e) {
    return toast(e.message, 'error');
  }
  if (!res) return;
  const { img } = res;
  const d = app.doc;
  const guess = img.width > img.height ? img.height : img.width;
  const r = await form('Découper la spritesheet', [
    { name: 'fw', label: 'Largeur d’une frame (px)', type: 'number', value: Math.min(guess, img.width), min: 1 },
    { name: 'fh', label: 'Hauteur d’une frame (px)', type: 'number', value: Math.min(guess, img.height), min: 1 },
    { name: 'count', label: 'Nombre de frames (vide = toutes)', type: 'number', value: '', min: 1 },
    { name: 'resize', label: 'Adapter le canevas à la taille d’une frame', type: 'checkbox', value: d.width !== guess || d.height !== guess },
  ], 'Importer');
  if (!r || !r.fw || !r.fh) return;
  const cols = Math.floor(img.width / r.fw), rows = Math.floor(img.height / r.fh);
  const total = Math.min(cols * rows, r.count || Infinity);
  if (!total) return toast('Taille de frame trop grande pour cette image', 'error');
  structural(() => {
    if (r.resize) d.resize(r.fw, r.fh, 'topleft');
    const layer = curLayer();
    for (let k = 0; k < total; k++) {
      const fi = app.frameIndex + k;
      if (fi >= d.frames.length) d.frames.push(d.makeFrame());
      const frame = d.frames[fi];
      const sx = (k % cols) * r.fw, sy = Math.floor(k / cols) * r.fh;
      const tile = makeCanvas(r.fw, r.fh);
      tile.getContext('2d').drawImage(img, sx, sy, r.fw, r.fh, 0, 0, r.fw, r.fh);
      const cel = d.getCel(layer.id, frame.id);
      if (d.mode === 'pixel') {
        const c = ctx2d(cel);
        c.clearRect(0, 0, d.width, d.height);
        c.drawImage(tile, 0, 0);
        d.updateFlag(layer.id, frame.id);
      } else {
        cel.shapes = [imageShape(tile.toDataURL(), r.fw, r.fh, 0, 0, r.fw, r.fh)];
      }
    }
  });
  if (r.resize) fitView();
  toast(`${total} frames importées`, 'ok');
}

// ------------------------------------------------------------ Canevas / presets
export async function resizeCanvasDialog(w = null, h = null) {
  const d = app.doc;
  const r = await form('Taille du canevas', [
    { name: 'w', label: 'Largeur', type: 'number', value: w ?? d.width, min: 1, max: 8192 },
    { name: 'h', label: 'Hauteur', type: 'number', value: h ?? d.height, min: 1, max: 8192 },
    { name: 'anchor', label: 'Ancrage du contenu', type: 'select', value: 'center', options: [['center', 'Centre'], ['topleft', 'Haut-gauche']] },
  ], 'Redimensionner');
  if (!r || !r.w || !r.h) return;
  const nw = Math.max(1, Math.min(8192, Math.round(r.w))), nh = Math.max(1, Math.min(8192, Math.round(r.h)));
  if (nw === d.width && nh === d.height) return;
  structural(() => d.resize(nw, nh, r.anchor));
  app.sel = null;
  fitView();
  toast(`Canevas : ${nw} × ${nh}`);
}
export const sizePresets = () => SIZE_PRESETS[app.mode];

export const getBrushes = () => store('brushes') || [];
export async function saveBrush() {
  const r = await form('Enregistrer le pinceau', [{ name: 'name', label: 'Nom du preset', value: `${app.mode === 'pixel' ? 'Pixel' : 'Trait'} ${app.mode === 'pixel' ? app.pixelSize : app.vectorSize}px` }], 'Enregistrer');
  if (!r || !r.name.trim()) return;
  const b = { name: r.name.trim().slice(0, 24), mode: app.mode, tool: ['select', 'pointer', 'hand'].includes(app.tool) ? (app.mode === 'pixel' ? 'pencil' : 'brush') : app.tool, size: app.mode === 'pixel' ? app.pixelSize : app.vectorSize, color: app.color, fill: app.fillShapes };
  store('brushes', [...getBrushes(), b]);
  refreshUI();
  toast('Pinceau enregistré', 'ok');
}
export function applyBrush(b) {
  if (b.mode !== app.mode) return toast('Ce pinceau est pour l’autre mode');
  setTool(b.tool);
  if (b.mode === 'pixel') app.pixelSize = b.size;
  else app.vectorSize = b.size;
  app.color = b.color;
  app.fillShapes = !!b.fill;
  refreshUI();
  requestRender();
}
export function deleteBrush(i) {
  const list = getBrushes();
  list.splice(i, 1);
  store('brushes', list);
  refreshUI();
}

// ------------------------------------------------------------ Affichage
export function setAccent(hex) {
  app.accent = hex;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  document.documentElement.style.setProperty('--accent', hex);
  document.documentElement.style.setProperty('--accent-rgb', `${r},${g},${b}`);
  store('accent', hex);
  requestRender();
  refreshUI();
}
export function toggle(key) {
  app[key] = !app[key];
  if (key === 'showGrid' && app.doc) store('showGrid.' + app.doc.mode, app.showGrid);
  if (key === 'showRulers') document.getElementById('stage').classList.toggle('no-rulers', !app.showRulers);
  if (key === 'showRulers') window.dispatchEvent(new Event('resize'));
  requestRender();
  refreshUI();
}
/** Mode tuile ('x', 'y' ou 'xy') ; recliquer le mode actif le désactive */
export function setTile(mode) {
  app.tile = app.tile === mode ? '' : mode;
  if (app.tile) {
    fitTiles();
    toast(app.tile === 'xy' ? 'Mode tuile : le dessin se répète tout autour, dessine sur les bords pour raccorder' : app.tile === 'x' ? 'Mode tuile horizontal' : 'Mode tuile vertical');
  }
  requestRender();
  refreshUI();
}

export function toggleOnion() {
  app.onion.enabled = !app.onion.enabled;
  requestRender();
  refreshUI();
}

// ------------------------------------------------------------ Remplacer une couleur partout
/**
 * Remplace une couleur par une autre. scope : 'cel' (ce calque, cette frame), 'layer' (ce calque, toutes les frames),
 * 'frame' (tous les calques, cette frame), 'all' (toute l'animation). tol : tolérance 0 à 100.
 * Les calques verrouillés ne sont pas touchés. Renvoie le nombre de pixels (ou de traits) changés.
 */
export function replaceColor(from, to, scope = 'all', tol = 0) {
  const d = app.doc;
  if (!d || !from) return 0;
  const clear = !to || to === 'transparent';
  const [fr, fg, fb] = hexToRgba(from), T = clear ? null : hexToRgba(to), lim = Math.round((tol / 100) * 255);
  const near = (r, g, b) => Math.max(Math.abs(r - fr), Math.abs(g - fg), Math.abs(b - fb)) <= lim;
  const layers = (scope === 'cel' || scope === 'layer' ? [curLayer()] : d.layers).filter((l) => !l.locked);
  const frames = scope === 'cel' || scope === 'frame' ? [d.frames[app.frameIndex]] : d.frames;
  let n = 0;
  const ok = structural(() => {
    for (const l of layers) for (const f of frames) {
      if (d.mode === 'pixel') {
        if (!d.hasContent(l.id, f.id)) continue;
        const ctx = ctx2d(d.getCel(l.id, f.id)), img = ctx.getImageData(0, 0, d.width, d.height), D = img.data;
        let k = 0;
        for (let i = 0; i < D.length; i += 4) {
          if (!D[i + 3] || !near(D[i], D[i + 1], D[i + 2])) continue;
          if (clear) D[i + 3] = 0;
          else { D[i] = T[0]; D[i + 1] = T[1]; D[i + 2] = T[2]; }
          k++;
        }
        if (k) { ctx.putImageData(img, 0, 0); d.updateFlag(l.id, f.id); n += k; }
      } else {
        const cel = d.cels.get(d.key(l.id, f.id));
        if (!cel?.shapes?.length) continue;
        const hits = (c) => c && c !== 'transparent' && /^#?[0-9a-f]{6}/i.test(c) && near(...hexToRgba(c));
        if (!cel.shapes.some((s) => hits(s.stroke) || hits(s.fill))) continue;
        const mine = d.getCel(l.id, f.id);
        for (const s of mine.shapes) {
          let changed = false;
          if (hits(s.stroke)) { s.stroke = clear ? null : to; changed = true; }
          if (hits(s.fill)) { s.fill = clear ? null : to; changed = true; }
          if (changed) n++;
        }
      }
    }
    if (!n) return false;
  });
  if (ok) { requestRender(); refreshUI(); }
  return n;
}

export async function replaceColorDialog(from = null, to = null) {
  if (!app.doc) return;
  const hex = (c, def) => (c && c !== 'transparent' ? c : def);
  const r = await form('Remplacer une couleur', [
    { name: 'from', label: 'Couleur à remplacer', type: 'color', value: hex(from || app.color, '#000000') },
    { name: 'to', label: 'Nouvelle couleur', type: 'color', value: hex(to || app.color2, '#ffffff') },
    { name: 'clear', label: 'Effacer cette couleur au lieu de la remplacer (transparent)', type: 'checkbox', value: (to || app.color2) === 'transparent' },
    { name: 'scope', label: 'Où', type: 'select', value: 'all', options: [['cel', 'Ce calque, cette frame'], ['layer', 'Ce calque, toutes les frames'], ['frame', 'Tous les calques, cette frame'], ['all', 'Toute l’animation (tous les calques, toutes les frames)']] },
    { name: 'tol', label: 'Tolérance (0 = exactement cette couleur)', type: 'number', value: 0, min: 0, max: 100, hint: app.mode === 'pixel' ? 'Monte un peu pour prendre aussi les couleurs très proches' : 'Change les traits et les remplissages de cette couleur' },
  ], 'Remplacer');
  if (!r) return;
  const n = replaceColor(r.from, r.clear ? 'transparent' : r.to, r.scope, Math.max(0, Math.min(100, r.tol || 0)));
  toast(n ? (app.mode === 'pixel' ? `${n} pixels changés` : `${n} traits changés`) + ' (Ctrl+Z pour annuler)' : 'Cette couleur n’a été trouvée nulle part (essaie avec un peu de tolérance)', n ? 'ok' : 'warn', 4000);
}

// ------------------------------------------------------------ Tags d'animation (boucles nommées : marche, saut…)
/** Avant de supprimer la frame i : un tag qui commençait ou finissait dessus se resserre (ou disparaît s'il n'avait qu'elle) */
function fixTagsBeforeDelete(d, i) {
  const id = d.frames[i]?.id;
  if (!id || !d.tags?.length) return;
  d.tags = d.tags.filter((t) => {
    const r = d.tagRange(t);
    if (!r) return false;
    if (r[0] === r[1] && r[0] === i) return false;
    if (t.from === id || t.to === id) {
      const [a, b] = r, na = a === i ? a + 1 : a, nb = b === i ? b - 1 : b;
      t.from = d.frames[na].id;
      t.to = d.frames[nb].id;
    }
    return true;
  });
}
export function addTag(name, from, to, color = null) {
  const d = app.doc, n = d.frames.length;
  const a = Math.max(0, Math.min(n - 1, from)), b = Math.max(0, Math.min(n - 1, to));
  const t = { id: newId(), name: String(name || 'Tag').trim().slice(0, 40) || 'Tag', color: color || TAG_COLORS[(d.tags?.length || 0) % TAG_COLORS.length], from: d.frames[Math.min(a, b)].id, to: d.frames[Math.max(a, b)].id };
  structural(() => { d.tags = [...(d.tags || []), t]; });
  return t;
}
export function updateTag(id, props) {
  const d = app.doc;
  structural(() => {
    const t = d.tags.find((x) => x.id === id);
    if (!t) return false;
    if (props.name !== undefined) t.name = String(props.name).trim().slice(0, 40) || t.name;
    if (props.color) t.color = props.color;
    if (props.from !== undefined || props.to !== undefined) {
      const r = d.tagRange(t) || [0, 0], n = d.frames.length;
      const a = Math.max(0, Math.min(n - 1, props.from ?? r[0])), b = Math.max(0, Math.min(n - 1, props.to ?? r[1]));
      t.from = d.frames[Math.min(a, b)].id;
      t.to = d.frames[Math.max(a, b)].id;
    }
  });
}
export function deleteTag(id) {
  if (app.playTag === id) app.playTag = null;
  structural(() => { app.doc.tags = app.doc.tags.filter((x) => x.id !== id); });
}
/** Choisir un tag : la lecture boucle dessus (re-cliquer le retire) */
export function selectTag(id) {
  const d = app.doc, t = d.tags.find((x) => x.id === id);
  app.playTag = app.playTag === id ? null : id;
  if (app.playTag && t) {
    const r = d.tagRange(t);
    if (r && (app.frameIndex < r[0] || app.frameIndex > r[1])) setFrame(r[0]);
  }
  refreshUI();
}
export async function tagDialog(id = null, fi = app.frameIndex) {
  const d = app.doc, t = id && d.tags.find((x) => x.id === id), r = t ? d.tagRange(t) : [fi, Math.min(d.frames.length - 1, fi + 3)];
  const res = await form(t ? 'Modifier le tag' : 'Nouveau tag d’animation', [
    { name: 'name', label: 'Nom', value: t ? t.name : `Tag ${(d.tags?.length || 0) + 1}`, placeholder: 'marche, saut, attente…' },
    { name: 'from', label: 'De la frame', type: 'number', value: r[0] + 1, min: 1, max: d.frames.length },
    { name: 'to', label: 'À la frame', type: 'number', value: r[1] + 1, min: 1, max: d.frames.length },
    { name: 'color', label: 'Couleur', type: 'color', value: t ? t.color : TAG_COLORS[(d.tags?.length || 0) % TAG_COLORS.length] },
  ], t ? 'Enregistrer' : 'Créer le tag');
  if (!res) return;
  const from = (res.from || 1) - 1, to = (res.to || res.from || 1) - 1;
  if (t) updateTag(t.id, { name: res.name, from, to, color: res.color });
  else {
    const nt = addTag(res.name, from, to, res.color);
    toast(`Tag « ${nt.name} » créé : clique-le au-dessus de la timeline pour le lire en boucle`, 'ok', 4000);
  }
}

// ------------------------------------------------------------ Palettes : importer, extraire, exporter
export const customPalettes = () => store('customPalettes') || [];
function saveCustomPalette(name, colors) {
  const list = customPalettes().filter((p) => p.name !== name);
  list.unshift({ name, colors });
  store('customPalettes', list.slice(0, 40));
}
export function deleteCustomPalette(name) {
  store('customPalettes', customPalettes().filter((p) => p.name !== name));
  refreshUI();
  toast(`Palette « ${name} » retirée`);
}
const hex2 = (n) => Math.max(0, Math.min(255, n | 0)).toString(16).padStart(2, '0');
/** Lit un fichier de palette : GIMP / Aseprite / Krita (.gpl), Lospec (.hex), JASC (.pal), Paint.NET (.txt), ou n'importe quel texte avec des #rrggbb */
export function parsePalette(text) {
  const out = [], add = (r, g, b) => out.push('#' + hex2(r) + hex2(g) + hex2(b));
  const lines = text.replace(/\r/g, '').split('\n');
  if (/^GIMP Palette/i.test(lines[0])) {
    for (const l of lines.slice(1)) { const m = l.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/); if (m) add(+m[1], +m[2], +m[3]); }
  } else if (/^JASC-PAL/i.test(lines[0])) {
    for (const l of lines.slice(3)) { const m = l.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/); if (m) add(+m[1], +m[2], +m[3]); }
  } else {
    for (const l of lines) {
      const t = l.trim();
      if (!t || t.startsWith(';')) continue;
      // Paint.NET : AARRGGBB ; Lospec : RRGGBB ; ailleurs : #rrggbb dans le texte
      let m = t.match(/^([0-9a-f]{2})([0-9a-f]{6})$/i);
      if (m) { out.push('#' + m[2].toLowerCase()); continue; }
      m = t.match(/^#?([0-9a-f]{6})$/i);
      if (m) { out.push('#' + m[1].toLowerCase()); continue; }
      for (const h of t.matchAll(/#([0-9a-f]{6})\b/gi)) out.push('#' + h[1].toLowerCase());
    }
  }
  return [...new Set(out)].slice(0, 256);
}
/** Couleurs principales d'une image (coupe médiane) : toutes si l'image en a peu, sinon les max plus représentatives */
export function extractColors(data, max = 32) {
  const seen = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const k = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  const toHex = (k) => '#' + k.toString(16).padStart(6, '0');
  if (seen.size <= max) return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => toHex(k));
  let boxes = [[...seen.entries()].map(([k, n]) => [(k >> 16) & 255, (k >> 8) & 255, k & 255, n])];
  while (boxes.length < max) {
    // on coupe la boîte la plus étendue en deux, sur son axe le plus long
    let bi = -1, bestR = -1, axis = 0;
    boxes.forEach((bx, i) => {
      if (bx.length < 2) return;
      for (let a = 0; a < 3; a++) {
        let lo = 255, hi = 0;
        for (const c of bx) { if (c[a] < lo) lo = c[a]; if (c[a] > hi) hi = c[a]; }
        if (hi - lo > bestR) { bestR = hi - lo; bi = i; axis = a; }
      }
    });
    if (bi < 0) break;
    const bx = boxes[bi].sort((u, v) => u[axis] - v[axis]);
    const total = bx.reduce((s, c) => s + c[3], 0);
    let acc = 0, cut = 1;
    for (let i = 0; i < bx.length; i++) { acc += bx[i][3]; if (acc >= total / 2) { cut = Math.max(1, Math.min(bx.length - 1, i + 1)); break; } }
    boxes.splice(bi, 1, bx.slice(0, cut), bx.slice(cut));
  }
  return boxes.map((bx) => {
    const n = bx.reduce((s, c) => s + c[3], 0) || 1;
    return { c: '#' + [0, 1, 2].map((a) => hex2(Math.round(bx.reduce((s, c) => s + c[a] * c[3], 0) / n))).join(''), n };
  }).sort((a, b) => b.n - a.n).map((x) => x.c).filter((c, i, a) => a.indexOf(c) === i);
}
function usePalette(name, colors) {
  if (!colors.length) return toast('Aucune couleur trouvée dans ce fichier', 'warn');
  saveCustomPalette(name, colors);
  app.palette = [...colors];
  app.paletteName = name;
  refreshUI();
  toast(`Palette « ${name} » : ${colors.length} couleurs (gardée dans l’onglet Presets › Palettes)`, 'ok', 4000);
}
export async function importPalette() {
  const f = await openFile([{ name: 'Palettes et images', extensions: ['gpl', 'hex', 'pal', 'txt', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }]);
  if (!f) return;
  const name = baseName(f.name || 'Palette').replace(/\.[^.]+$/, '').slice(0, 30) || 'Palette';
  if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name || '')) {
    const img = await loadImage(bytesToDataURL(f.bytes, mimeFromName(f.name)));
    const c = makeCanvas(Math.min(img.width, 512), Math.min(img.height, 512 * img.height / Math.max(1, img.width)));
    const x = ctx2d(c);
    x.imageSmoothingEnabled = false;
    x.drawImage(img, 0, 0, c.width, c.height);
    return usePalette(name, extractColors(x.getImageData(0, 0, c.width, c.height).data, 32));
  }
  usePalette(name, parsePalette(new TextDecoder().decode(f.bytes)));
}
/** Les couleurs utilisées dans le dessin (toutes les frames, tous les calques) */
export function paletteFromDrawing() {
  const d = app.doc;
  if (!d) return;
  let colors;
  if (d.mode === 'pixel') {
    const all = [];
    for (let i = 0; i < d.frames.length && i < 200; i++) all.push(compositeFrameFor(d, i));
    const big = new Uint8ClampedArray(all.reduce((s, a) => s + a.length, 0));
    let o = 0;
    for (const a of all) { big.set(a, o); o += a.length; }
    colors = extractColors(big, 64);
  } else {
    const set = new Set();
    for (const c of d.cels.values()) for (const s of c.shapes || []) { if (s.stroke && s.stroke !== 'transparent') set.add(s.stroke); if (s.fill) set.add(s.fill); }
    colors = [...set].filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 64);
  }
  usePalette(`${app.fileName || 'Dessin'} (couleurs)`.slice(0, 30), colors);
}
function compositeFrameFor(d, i) {
  const c = makeCanvas(d.width, d.height), x = ctx2d(c);
  for (const l of d.layers) {
    if (!l.visible || l.ref || !d.hasContent(l.id, d.frames[i].id)) continue;
    x.globalAlpha = l.opacity;
    x.drawImage(d.getCel(l.id, d.frames[i].id), 0, 0);
  }
  return x.getImageData(0, 0, c.width, c.height).data;
}
export async function exportPalette() {
  const rows = app.palette.filter((c) => c && c !== 'transparent').map((c) => { const [r, g, b] = hexToRgba(c); return `${String(r).padStart(3)} ${String(g).padStart(3)} ${String(b).padStart(3)}\t${c}`; });
  const text = `GIMP Palette\nName: ${app.paletteName || 'Animotion'}\nColumns: 8\n#\n${rows.join('\n')}\n`;
  const ok = await saveFile(new TextEncoder().encode(text), `${(app.paletteName || 'palette').replace(/[\\/:*?"<>|]/g, '')}.gpl`, [{ name: 'Palette GIMP / Aseprite / Krita', extensions: ['gpl'] }]);
  if (ok) toast('Palette exportée (.gpl : marche dans Aseprite, Krita, GIMP…)', 'ok');
}
