// Claude pilote Animotion (MCP) : exécution des actions reçues du pont `Animotion.exe --mcp`
import { app, curLayer, refreshUI, hooks } from './state.js';
import { isTauri } from './platform.js';
import * as A from './actions.js';
import * as X from './export.js';
import { Doc, normalizeShape, newId } from './doc.js';
import { structural, pushHistory, celEntry, undo, redo } from './history.js';
import { compositeFrame, BLEND_MODES } from './render.js';
import { requestRender } from './view.js';
import { commitFloating, TOOL_DEFS, setTool, inBrush, PIXEL_BRUSHES, wandRegion, setSelectionArray } from './tools.js';
import * as Tl from './tools.js';
import * as P from './presets.js';
import { montageTools } from './mcp-montage.js';
import { runCode, applyCodeResult } from './codeanim.js';
import { API_DOC } from './codeanim-engine.js';
import { VECTOR_BRUSHES } from './render.js';
import { scaleNearest, loadImage, bytesToDataURL, mimeFromName } from './util.js';
import { readPath } from './platform.js';
import { ghostOn, ghostSettings, clickOn, animateSteps, moveTo, docToScreen } from './ghost.js';
import { revealFrames } from './reveal.js';
import { bbox, shapePath } from './render.js';
import { renderAdjust } from './imageedit.js';
import { fitView, setZoom } from './view.js';
import { PALETTES } from './palettes.js';
import { toast, modal, progressState } from './dialogs.js';
import { parseLooseJSON, ctx2d, el, escapeHtml, makeCanvas, cloneCanvas, normalizeHex } from './util.js';

const T = window.__TAURI__;

class UserError extends Error {}
const need = (cond, msg) => {
  if (!cond) throw new UserError(msg);
};
const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 1) }] });
const onStart = () => !document.getElementById('startScreen').classList.contains('hidden');
const requireDoc = () => {
  need(!hooks.montage?.isOpen(), 'L’utilisateur est dans le mode Montage (montage vidéo) : utilise les actions montage_* (montage_state, montage_add, montage_update…). Les outils de dessin ne s’y appliquent pas : pour dessiner, demande-lui de revenir à l’accueil, ou crée/ouvre une animation avec new_project ou open_animo (le montage sera fermé).');
  need(app.doc && !onStart(), 'Aucun projet ouvert : utilise new_project ou open_animo.');
};
const requireMode = (m) => need(app.doc.mode === m, m === 'pixel'
  ? 'Ce projet est en mode dessin vectoriel : utilise draw_shapes.'
  : 'Ce projet est en pixel art : utilise draw_pixels.');

function layerIdx(v) {
  const d = app.doc;
  if (v === undefined || v === null || v === '') return app.layerIndex;
  if (/^(tout|all|\*)$/i.test(String(v).trim())) {
    need(d.mode === 'pixel', 'Le calque « Tout » existe seulement en pixel art.');
    A.setAllLayers(true);
    return app.layerIndex;
  }
  if (typeof v === 'number' || /^\d+$/.test(String(v))) {
    const i = +v;
    need(i >= 0 && i < d.layers.length, `Calque ${v} inexistant (index de 0 à ${d.layers.length - 1}).`);
    return i;
  }
  const i = d.layers.findIndex((l) => l.id === v || l.name.toLowerCase() === String(v).toLowerCase());
  need(i >= 0, `Calque « ${v} » introuvable.`);
  return i;
}
function frameIdx(v) {
  const d = app.doc;
  if (v === undefined || v === null || v === '') return app.frameIndex;
  const i = Math.round(+v);
  need(Number.isFinite(i) && i >= 0 && i < d.frames.length, `Frame ${v} inexistante (index de 0 à ${d.frames.length - 1}).`);
  return i;
}
function editableLayer(li) {
  const l = app.doc.layers[li];
  need(!l.locked, `Le calque « ${l.name} » est verrouillé.`);
  return l;
}
/** Réglage « À la main » : l'utilisateur veut voir le dessin se faire, pas une animation qui apparaît d'un coup */
const needHand = () => need(!ghostSettings.byHand, 'L’utilisateur a choisi « À la main » : il veut te voir dessiner. Les animations créées d’un coup (animate_code, open_animo) sont coupées. Dessine avec new_project, add_layer, draw_pixels, draw_shapes, draw_line, draw_rect, draw_ellipse, fill, puis anime frame par frame : add_frames (duplicate: true), move_selection, move_content, retouches. Ne lui demande pas de changer ce réglage, sauf si c’est vraiment impossible autrement.');
function guardDirty(discard) {
  if (hooks.montage?.dirty() && !discard) {
    throw new UserError(`Le montage « ${hooks.montage.name()} » a des modifications non enregistrées. Demande à l'utilisateur de l'enregistrer (Ctrl+S dans le montage) ou s'il accepte de l'abandonner (puis rappelle avec discard_changes: true).`);
  }
  if (app.doc && app.dirty && !onStart() && !discard) {
    throw new UserError(`Le projet « ${app.fileName} » a des modifications non enregistrées. Demande à l'utilisateur s'il faut l'enregistrer (save_project) ou l'abandonner (puis rappelle avec discard_changes: true).`);
  }
  app.dirty = false; // l'utilisateur a accepté de l'abandonner
}
function show(fi, li) {
  app.frameIndex = fi;
  if (li !== undefined) app.layerIndex = li;
  requestRender();
  refreshUI();
}

function summary() {
  const d = app.doc;
  if (hooks.montage?.isOpen()) {
    const i = hooks.montage.info();
    return { projet: null, ecran: 'montage', montage: { nom: hooks.montage.name(), largeur: i.width, hauteur: i.height, clips: i.clips, duree_s: +i.duration.toFixed(2), modifie: hooks.montage.dirty() }, conseil: 'L’utilisateur fait un montage vidéo : utilise montage_state pour le détail et les actions montage_* pour le modifier. Pour dessiner, crée ou ouvre une animation avec new_project ou open_animo (le montage sera fermé).' };
  }
  if (!d || onStart()) return { projet: null, ecran: 'accueil', conseil: 'Crée un projet avec new_project ou open_animo.' };
  return {
    nom: app.fileName,
    mode: d.mode,
    largeur: d.width,
    hauteur: d.height,
    fps: d.fps,
    enregistre: !app.dirty,
    methode: ghostSettings.byHand ? 'À la main : dessine étape par étape, animate_code et open_animo sont coupés par l’utilisateur.' : undefined,
    fichier: app.filePath,
    calques: d.layers.map((l, i) => ({ index: i, id: l.id, nom: l.name, visible: l.visible, verrouille: l.locked, opacite: l.opacity, fusion: l.blend || undefined })),
    frames: d.frames.map((f, i) => ({
      index: i, id: f.id, duree_ms: Math.round(d.duration(i)),
      calques_dessines: d.layers.map((l, li) => (d.hasContent(l.id, f.id) ? li : null)).filter((v) => v !== null),
    })),
    tags: d.tags?.length ? d.tags.map((t) => { const r = d.tagRange(t); return r && { nom: t.name, de_frame: r[0], a_frame: r[1] }; }).filter(Boolean) : undefined,
    selection: { frame: app.frameIndex, calque: app.allLayers ? 'Tout' : app.layerIndex },
    couleurs: { principale: app.color, secondaire: app.color2 },
    palette: app.palette,
    pelure_oignon: app.onion,
    grille: { affichee: app.showGrid, grande_grille: app.gridMajor, magnetisme: app.grid.snap },
    selection_dessin: selInfo(),
    reglages_dessin: {
      outil: app.tool, symetrie_horizontale: app.symH, symetrie_verticale: app.symV, mode_tuile: app.tile || 'non',
      pixel_perfect: app.pixelPerfect, forme_crayon_pixel: app.pixelBrush, style_pinceau: app.vectorBrush,
      taille: d.mode === 'pixel' ? app.pixelSize : app.vectorSize,
      baguette: { mode: app.wandMode, sensibilite: app.wandTol, tous_les_calques: app.wandAll },
    },
    presets: P.getPresets().map((p) => ({ nom: p.name, type: p.scene ? 'scene' : p.kind, info: P.presetInfo(p) || undefined })),
  };
}
function selInfo() {
  if (app.mode === 'pixel') {
    const f = app.floating, s = f ? { x: f.x, y: f.y, w: f.canvas.width, h: f.canvas.height, mask: f.mask } : app.sel;
    if (!s) return null;
    let n = s.w * s.h;
    if (s.mask) { const dd = ctx2d(s.mask).getImageData(0, 0, s.w, s.h).data; n = 0; for (let i = 3; i < dd.length; i += 4) if (dd[i] > 127) n++; }
    return { x: s.x, y: s.y, largeur: s.w, hauteur: s.h, pixels: n, forme_libre: !!s.mask, en_main: !!f };
  }
  return app.vsel.size ? { formes: [...app.vsel] } : null;
}

async function documentsPath(file) {
  try {
    return await T.path.join(await T.path.documentDir(), 'Animotion', file);
  } catch {
    throw new UserError('Impossible de trouver le dossier Documents : précise path.');
  }
}
const safeName = () => (app.fileName && app.fileName !== 'Sans titre' ? app.fileName : 'animation').replace(/[\\/:*?"<>|]/g, '_');

// ---------------------------------------------------------- Mise en scène (souris fantôme)
async function useTool(tool) {
  if (!ghostOn() || !TOOL_DEFS[tool]) return;
  const name = app.mode === 'pixel' && tool === 'brush' ? 'pencil' : app.mode === 'vector' && tool === 'pencil' ? 'brush' : tool;
  await clickOn(`#toolbar .tbtn[title^="${TOOL_DEFS[name].label} ("]`);
  setTool(name);
}
async function goToFrame(fi, li) {
  if (ghostOn() && fi !== app.frameIndex) await clickOn(`#timeline th.fnum[data-f="${fi}"]`);
  show(fi, li);
}
const color = (c, def = '#000000') => (c === 'transparent' || c === null ? 'transparent' : c ? String(c) : def);

/** Pixel : peint une liste [x, y, couleur] (couleur 'transparent' = effacer), progressivement si la souris fantôme est active */
async function paintOps(fi, li, ops, { clear = false, tool = 'pencil' } = {}) {
  const d = app.doc, l = editableLayer(li), f = d.frames[fi];
  await useTool(tool);
  await goToFrame(fi, li);
  const c = ctx2d(d.getCel(l.id, f.id));
  const before = c.getImageData(0, 0, d.width, d.height);
  if (clear) c.clearRect(0, 0, d.width, d.height);
  ops = applyDrawSettings(ops);
  const inside = ops.filter(([x, y]) => x >= 0 && y >= 0 && x < d.width && y < d.height);
  const steps = inside.map(([x, y, col]) => ({
    x: x + 0.5, y: y + 0.5,
    run: () => {
      if (col === 'transparent') c.clearRect(x, y, 1, 1);
      else {
        c.fillStyle = col;
        c.fillRect(x, y, 1, 1);
      }
    },
  }));
  await animateSteps(steps, requestRender);
  pushHistory(celEntry(l.id, f.id, before, c.getImageData(0, 0, d.width, d.height)));
  d.updateFlag(l.id, f.id);
  requestRender();
  refreshUI();
  return inside.length;
}

/** Pixel : comme pour l'utilisateur, la symétrie et le mode tuile s'appliquent aussi aux dessins de Claude */
function applyDrawSettings(ops) {
  const d = app.doc, W = d.width, H = d.height, out = [];
  const tx = app.tile.includes('x'), ty = app.tile.includes('y');
  const wrap = ([x, y, c]) => [tx ? ((x % W) + W) % W : x, ty ? ((y % H) + H) % H : y, c];
  for (const o of ops) {
    out.push(wrap(o));
    if (app.symH) out.push(wrap([W - 1 - o[0], o[1], o[2]]));
    if (app.symV) out.push(wrap([o[0], H - 1 - o[1], o[2]]));
    if (app.symH && app.symV) out.push(wrap([W - 1 - o[0], H - 1 - o[1], o[2]]));
  }
  return out;
}

/** Dessin : ajoute des formes, en les « traçant » avec la souris fantôme */
async function addShapes(fi, li, list, { clear = false, tool = 'brush' } = {}) {
  const d = app.doc, l = editableLayer(li), f = d.frames[fi];
  await useTool(tool);
  await goToFrame(fi, li);
  const cel = d.getCel(l.id, f.id);
  const before = structuredClone(cel.shapes);
  if (clear) cel.shapes = [];
  for (const s of list) {
    if (!ghostOn() || s.img) {
      cel.shapes.push(s);
      continue;
    }
    const temp = { ...s, pts: [s.pts[0]], closed: false, fill: null, stroke: s.stroke || s.fill };
    cel.shapes.push(temp);
    const pts = s.pts.length > 40 ? s.pts.filter((_, i) => i % Math.ceil(s.pts.length / 40) === 0).concat([s.pts.at(-1)]) : s.pts;
    const steps = pts.map((p, i) => ({ x: p[0], y: p[1], run: () => (temp.pts = s.pts.slice(0, Math.max(1, Math.round(((i + 1) / pts.length) * s.pts.length)))) }));
    if (s.closed) steps.push({ x: s.pts[0][0], y: s.pts[0][1], run: () => {} });
    await animateSteps(steps, requestRender, Math.min(380, 1400 / list.length));
    Object.assign(temp, s);
  }
  pushHistory(celEntry(l.id, f.id, before, structuredClone(cel.shapes)));
  requestRender();
  refreshUI();
}

function lineOps(x0, y0, x1, y1, col, size = 1) {
  const out = [], s = Math.max(1, Math.round(size)), o = Math.floor((s - 1) / 2);
  [x0, y0, x1, y1] = [x0, y0, x1, y1].map(Math.round);
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    for (let a = 0; a < s; a++) for (let b = 0; b < s; b++) if (s === 1 || inBrush(app.pixelBrush || 'square', s, a, b, x0 - o + a, y0 - o + b)) out.push([x0 - o + a, y0 - o + b, col]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return out;
}
function ellipseOps(x, y, w, h, col, fill, size = 1) {
  const out = [], cx = x + w / 2, cy = y + h / 2, rx = w / 2, ry = h / 2;
  const inside = (px, py, shrink = 0) => {
    const ax = rx - shrink, ay = ry - shrink;
    if (ax <= 0 || ay <= 0) return false;
    const u = (px + 0.5 - cx) / ax, v = (py + 0.5 - cy) / ay;
    return u * u + v * v <= 1.0001;
  };
  const th = Math.max(1, Math.round(size));
  for (let py = Math.floor(y); py < y + h; py++) for (let px = Math.floor(x); px < x + w; px++) {
    if (!inside(px, py)) continue;
    if (!inside(px, py, th)) out.push([px, py, col]);
    else if (fill) out.push([px, py, fill]);
  }
  return out;
}
function rectOps(x, y, w, h, col, fill, size = 1) {
  const out = [], th = Math.max(1, Math.round(size));
  [x, y, w, h] = [x, y, w, h].map(Math.round);
  for (let py = y; py < y + h; py++) for (let px = x; px < x + w; px++) {
    const edge = px < x + th || px >= x + w - th || py < y + th || py >= y + h - th;
    if (edge && col) out.push([px, py, col]);
    else if (fill) out.push([px, py, fill]);
  }
  return out;
}

// ---------------------------------------------------------- Les actions
const TOOLS = {
  get_state: () => text({ ...summary(), ...(runningJob ? { tache_de_fond: jobInfo(runningJob) } : {}) }),
  job_status: ({ job } = {}) => {
    const j = job !== undefined ? jobs.get(+job) : runningJob || [...jobs.values()].pop();
    need(j, job !== undefined ? `Tâche ${job} inconnue.` : 'Aucune tâche de fond.');
    return text(jobInfo(j));
  },
  // dans l'appli, app_health est répondu directement par la partie Windows (même si l'affichage est planté)
  app_health: () => text({ info: 'Le carnet de santé complet est tenu par l’appli Windows. Ici (navigateur), aucun plantage n’est enregistré.' }),

  new_project({ mode = 'pixel', width, height, fps = 12, discard_changes }) {
    guardDirty(discard_changes);
    need(width >= 1 && height >= 1 && width <= 4096 && height <= 4096, 'Taille invalide (1 à 4096).');
    A.createProject(mode === 'vector' ? 'vector' : 'pixel', Math.round(width), Math.round(height), Math.max(1, Math.min(60, Math.round(fps) || 12)));
    return text({ ok: true, ...summary() });
  },

  async open_animo({ animo, name, discard_changes }) {
    needHand();
    guardDirty(discard_changes);
    let obj = typeof animo === 'string' ? parseLooseJSON(animo) : animo;
    need(obj && typeof obj === 'object', 'animo doit être un objet JSON.');
    obj = { app: 'animotion', ...obj };
    const doc = await Doc.load(obj);
    A.setDoc(doc, { name: name || 'Animation de Claude' });
    app.dirty = true;
    refreshUI();
    await revealFrames(0, doc.frames.length, doc.layers.map((l) => l.id));
    return text({ ok: true, ...summary() });
  },

  async draw_pixels({ rows, palette = {}, x = 0, y = 0, frame, layer, clear }) {
    requireDoc();
    requireMode('pixel');
    need(Array.isArray(rows) && rows.length, 'rows doit être une liste de lignes de texte.');
    const fi = frameIdx(frame), li = layerIdx(layer);
    const clearChars = new Set(['.', ' ', '_', '-', '0']);
    const ops = [];
    rows.forEach((row, ry) => {
      [...String(row)].forEach((ch, rx) => {
        const col = Object.prototype.hasOwnProperty.call(palette, ch) ? palette[ch] : clearChars.has(ch) ? undefined : '#ff00ff';
        if (col !== undefined) ops.push([Math.round(x) + rx, Math.round(y) + ry, col]);
      });
    });
    await paintOps(fi, li, ops, { clear, tool: 'pencil' });
    const missing = [...new Set(rows.join('').split(''))].filter((ch) => !(ch in palette) && !clearChars.has(ch));
    return text(`Dessiné sur la frame ${fi}, calque ${li} (« ${app.doc.layers[li].name} »).` + (missing.length ? ` Attention : caractères sans couleur dans palette, dessinés en magenta : ${missing.join(' ')}` : ''));
  },

  async draw_shapes({ shapes, frame, layer, clear }) {
    requireDoc();
    requireMode('vector');
    need(Array.isArray(shapes), 'shapes doit être une liste de formes.');
    const add = shapes.map(normalizeShape).filter(Boolean);
    const fi = frameIdx(frame), li = layerIdx(layer);
    const t = shapes[0]?.type;
    await addShapes(fi, li, add, { clear, tool: t === 'rect' ? 'rect' : t === 'circle' || t === 'ellipse' ? 'ellipse' : t === 'line' ? 'line' : 'brush' });
    return text(`${add.length} forme(s) ajoutée(s) sur la frame ${fi}, calque ${li}.` + (add.length < shapes.length ? ` ${shapes.length - add.length} forme(s) ignorée(s) car invalides.` : ''));
  },

  read_frame({ frame, layer, x, y, w, h }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = d.layers[li], f = d.frames[fi];
    const cel = d.cels.get(d.key(l.id, f.id));
    if (d.mode === 'vector') return text({ frame: fi, calque: li, formes: cel ? cel.shapes.map(({ id, ...s }) => s) : [] });
    if (!cel || !d.hasContent(l.id, f.id)) return text({ frame: fi, calque: li, vide: true });
    const data = ctx2d(cel).getImageData(0, 0, d.width, d.height).data;
    // zone : celle demandée, sinon le rectangle qui contient le dessin
    if (x === undefined || w === undefined) {
      let x0 = d.width, y0 = d.height, x1 = -1, y1 = -1;
      for (let py = 0; py < d.height; py++) for (let px = 0; px < d.width; px++) if (data[(py * d.width + px) * 4 + 3]) {
        x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py);
      }
      x = x0; y = y0; w = x1 - x0 + 1; h = y1 - y0 + 1;
    }
    x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y ?? 0));
    w = Math.min(Math.round(w), d.width - x); h = Math.min(Math.round(h ?? w), d.height - y);
    need(w > 0 && h > 0, 'Zone vide.');
    need(w <= 128 && h <= 128, `Zone trop grande (${w}×${h}) : précise x, y, w, h (128×128 max).`);
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz123456789#@$%&*+=?!';
    const pal = {}, byColor = new Map(), rows = [];
    for (let py = y; py < y + h; py++) {
      let row = '';
      for (let px = x; px < x + w; px++) {
        const i = (py * d.width + px) * 4;
        if (!data[i + 3]) { row += '.'; continue; }
        const hex = '#' + [data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('') + (data[i + 3] < 255 ? data[i + 3].toString(16).padStart(2, '0') : '');
        if (!byColor.has(hex)) {
          need(byColor.size < chars.length, 'Trop de couleurs différentes pour un affichage texte : utilise get_frame_image.');
          const ch = chars[byColor.size];
          byColor.set(hex, ch);
          pal[ch] = hex;
        }
        row += byColor.get(hex);
      }
      rows.push(row);
    }
    return text({ frame: fi, calque: li, x, y, w, h, rows, palette: pal });
  },

  get_frame_image({ frame, scale }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame);
    const big = Math.max(d.width, d.height);
    const s = scale > 0 ? Math.min(scale, d.mode === 'pixel' ? 32 : 4) : d.mode === 'pixel' ? Math.max(1, Math.min(16, Math.floor(512 / big))) : Math.min(1, 1024 / big);
    const c = compositeFrame(d, fi, s);
    return {
      content: [
        { type: 'image', data: c.toDataURL('image/png').split(',')[1], mimeType: 'image/png' },
        { type: 'text', text: `Frame ${fi} (${d.width}×${d.height}, affichée ×${+s.toFixed(2)}, fond transparent).` },
      ],
    };
  },

  add_frames({ count = 1, after, duplicate, duration }) {
    requireDoc();
    const d = app.doc;
    const at = frameIdx(after);
    count = Math.max(1, Math.min(200, Math.round(count) || 1));
    structural(() => {
      const src = d.frames[at];
      for (let k = 0; k < count; k++) {
        const f = d.makeFrame(duration > 0 ? Math.round(duration) : null);
        if (duplicate) {
          for (const l of d.layers) {
            const c = d.cels.get(d.key(l.id, src.id));
            if (c) {
              d.cels.set(d.key(l.id, f.id), d.copyCel(c));
              d.flags.set(d.key(l.id, f.id), d.flags.get(d.key(l.id, src.id)));
            }
          }
        }
        d.frames.splice(at + 1 + k, 0, f);
      }
      app.frameIndex = at + 1;
    });
    return text({ nouvelles_frames: Array.from({ length: count }, (_, k) => at + 1 + k), total: d.frames.length });
  },

  delete_frame({ frame }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame);
    need(d.frames.length > 1, 'Il faut garder au moins une frame.');
    structural(() => {
      d.removeFrames([fi]);
      app.frameIndex = Math.min(app.frameIndex, d.frames.length - 1);
    });
    return text({ ok: true, total: d.frames.length });
  },

  add_layer({ name, on_top }) {
    requireDoc();
    const d = app.doc;
    let index;
    structural(() => {
      const l = d.makeLayer(String(name || 'Calque ' + (d.layers.length + 1)).slice(0, 40));
      index = on_top ? d.layers.length : app.layerIndex + 1;
      d.layers.splice(index, 0, l);
      app.layerIndex = index;
    });
    return text({ index, id: d.layers[index].id, nom: d.layers[index].name });
  },

  clear_cel({ frame, layer }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = editableLayer(li), f = d.frames[fi];
    const before = d.getCelData(l.id, f.id);
    if (d.mode === 'pixel') ctx2d(d.getCel(l.id, f.id)).clearRect(0, 0, d.width, d.height);
    else d.getCel(l.id, f.id).shapes = [];
    pushHistory(celEntry(l.id, f.id, before, d.getCelData(l.id, f.id)));
    d.updateFlag(l.id, f.id);
    show(fi, li);
    return text('Cel vidée.');
  },

  select({ frame, layer }) {
    requireDoc();
    if (frame !== undefined) A.setFrame(frameIdx(frame));
    if (layer !== undefined) {
      const li = layerIdx(layer);
      if (!/^(tout|all|\*)$/i.test(String(layer).trim())) A.setLayer(li);
    }
    return text({ selection: { frame: app.frameIndex, calque: app.allLayers ? 'Tout' : app.layerIndex } });
  },

  set_timing({ fps, frame, duration }) {
    requireDoc();
    if (fps) A.setFps(fps);
    if (frame !== undefined && duration !== undefined) {
      const fi = frameIdx(frame);
      structural(() => {
        app.doc.frames[fi].duration = duration > 0 ? Math.max(10, Math.round(duration)) : null;
      });
    }
    return text({ fps: app.doc.fps, durees_ms: app.doc.frames.map((_, i) => Math.round(app.doc.duration(i))) });
  },

  play({ playing }) {
    requireDoc();
    if (playing) A.startPlay();
    else A.stopPlay();
    return text(app.playing ? 'Lecture en cours.' : 'Lecture arrêtée.');
  },

  undo({ steps = 1 }) {
    requireDoc();
    for (let i = 0; i < Math.max(1, Math.min(50, steps)); i++) undo();
    return text('Annulé.');
  },

  async save_project({ path, name }) {
    requireDoc();
    if (name) app.fileName = String(name);
    const target = path || app.filePath || (await documentsPath(safeName() + '.animo'));
    const ok = await A.saveProject(false, target);
    need(ok, 'L’enregistrement a échoué.');
    return text({ enregistre_dans: app.filePath || target });
  },

  async export({ format, path, scale }) {
    requireDoc();
    const ext = { gif: 'gif', png: 'png', sequence: 'zip', spritesheet: 'png', webm: 'webm', mp4: 'mp4' }[format];
    need(ext, 'Format inconnu : gif, png, sequence, spritesheet, webm ou mp4.');
    const suffix = { png: `_frame${app.frameIndex + 1}`, sequence: '_frames', spritesheet: '_spritesheet' }[format] || '';
    const target = path || (await documentsPath(safeName() + suffix + '.' + ext));
    const oldScale = app.render.scale;
    if (scale > 0) app.render.scale = scale;
    try {
      const fn = { gif: X.exportGIF, png: X.exportPNG, sequence: X.exportSequence, spritesheet: X.exportSpritesheet, webm: () => X.exportVideo('webm'), mp4: () => X.exportVideo('mp4') }[format];
      const written = await X.exportTo(target, fn);
      need(written, format === 'mp4' ? 'Export MP4 impossible sur ce PC : essaie webm.' : 'Export impossible.');
      return text({ fichier: written });
    } finally {
      app.render.scale = oldScale;
    }
  },

  // ======================================================== nouvelles actions
  async draw_line({ x1, y1, x2, y2, color: c, size = 1, frame, layer }) {
    requireDoc();
    const fi = frameIdx(frame), li = layerIdx(layer), col = color(c, app.color);
    if (app.doc.mode === 'pixel') {
      const n = await paintOps(fi, li, lineOps(x1, y1, x2, y2, col, size), { tool: 'line' });
      return text(`Ligne tracée (${n} pixels) sur la frame ${fi}.`);
    }
    await addShapes(fi, li, [normalizeShape({ type: 'line', x1, y1, x2, y2, stroke: col, strokeWidth: size })], { tool: 'line' });
    return text(`Ligne ajoutée sur la frame ${fi}.`);
  },

  async draw_rect({ x, y, w, h, color: c, fill, size = 1, frame, layer }) {
    requireDoc();
    const fi = frameIdx(frame), li = layerIdx(layer), col = c === undefined ? (fill ? null : app.color) : color(c);
    need(w > 0 && h > 0, 'w et h doivent être positifs.');
    if (app.doc.mode === 'pixel') {
      const n = await paintOps(fi, li, rectOps(x, y, w, h, col, fill ? color(fill) : null, size), { tool: 'rect' });
      return text(`Rectangle dessiné (${n} pixels) sur la frame ${fi}.`);
    }
    await addShapes(fi, li, [normalizeShape({ type: 'rect', x, y, w, h, stroke: col, fill, strokeWidth: size })], { tool: 'rect' });
    return text(`Rectangle ajouté sur la frame ${fi}.`);
  },

  async draw_ellipse({ x, y, w, h, color: c, fill, size = 1, frame, layer }) {
    requireDoc();
    const fi = frameIdx(frame), li = layerIdx(layer), col = c === undefined ? (fill ? null : app.color) : color(c);
    need(w > 0 && h > 0, 'w et h doivent être positifs.');
    if (app.doc.mode === 'pixel') {
      const n = await paintOps(fi, li, ellipseOps(x, y, w, h, col || fill, fill ? color(fill) : null, size), { tool: 'ellipse' });
      return text(`Ellipse dessinée (${n} pixels) sur la frame ${fi}.`);
    }
    await addShapes(fi, li, [normalizeShape({ type: 'ellipse', cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, stroke: col, fill, strokeWidth: size })], { tool: 'ellipse' });
    return text(`Ellipse ajoutée sur la frame ${fi}.`);
  },

  async fill({ x, y, color: c, frame, layer }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = editableLayer(li), col = color(c, app.color);
    if (d.mode === 'pixel') {
      x = Math.floor(x); y = Math.floor(y);
      need(x >= 0 && y >= 0 && x < d.width && y < d.height, 'Point en dehors du canevas.');
      const data = ctx2d(d.getCel(l.id, d.frames[fi].id)).getImageData(0, 0, d.width, d.height);
      const px = new Uint32Array(data.data.buffer), target = px[y * d.width + x];
      const seen = new Uint8Array(px.length), ops = [], queue = [[x, y]];
      seen[y * d.width + x] = 1;
      while (queue.length) { // parcours en largeur : la couleur se répand depuis le point (joli à regarder)
        const [qx, qy] = queue.shift();
        ops.push([qx, qy, col]);
        for (const [nx, ny] of [[qx + 1, qy], [qx - 1, qy], [qx, qy + 1], [qx, qy - 1]]) {
          const i = ny * d.width + nx;
          if (nx >= 0 && ny >= 0 && nx < d.width && ny < d.height && !seen[i] && px[i] === target) { seen[i] = 1; queue.push([nx, ny]); }
        }
      }
      await paintOps(fi, li, ops, { tool: 'bucket' });
      return text(`Zone remplie (${ops.length} pixels).`);
    }
    const cel = d.getCel(l.id, d.frames[fi].id);
    const hit = makeCanvas(1, 1).getContext('2d');
    const s = [...cel.shapes].reverse().find((sh) => !sh.img && sh.pts.length > 2 && hit.isPointInPath(shapePath(sh), x, y));
    need(s, 'Aucune forme à cet endroit : le remplissage en mode dessin colorie une forme existante.');
    await useTool('bucket');
    if (ghostOn()) { const p = docToScreen(x, y); await moveTo(p.x, p.y); }
    const before = structuredClone(cel.shapes);
    s.fill = col === 'transparent' ? null : col;
    pushHistory(celEntry(l.id, d.frames[fi].id, before, structuredClone(cel.shapes)));
    show(fi, li);
    return text('Forme remplie.');
  },

  async erase_area({ x = 0, y = 0, w, h, frame, layer }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = editableLayer(li);
    w = w ?? d.width; h = h ?? d.height;
    if (d.mode === 'pixel') {
      const n = await paintOps(fi, li, rectOps(x, y, w, h, null, 'transparent'), { tool: 'eraser' });
      return text(`${n} pixels effacés.`);
    }
    const cel = d.getCel(l.id, d.frames[fi].id), before = structuredClone(cel.shapes);
    await useTool('eraser');
    const keep = cel.shapes.filter((s) => { const b = bbox(s); return !(b.x < x + w && b.x + b.w > x && b.y < y + h && b.y + b.h > y); });
    const removed = cel.shapes.length - keep.length;
    cel.shapes = keep;
    pushHistory(celEntry(l.id, d.frames[fi].id, before, structuredClone(keep)));
    show(fi, li);
    return text(`${removed} forme(s) effacée(s).`);
  },

  move_content({ dx = 0, dy = 0, frame, layer, all_frames }) {
    requireDoc();
    const d = app.doc, li = layerIdx(layer), l = editableLayer(li);
    const list = all_frames ? d.frames.map((_, i) => i) : [frameIdx(frame)];
    structural(() => {
      for (const fi of list) {
        const cel = d.getCel(l.id, d.frames[fi].id, false);
        if (!cel) continue;
        if (d.mode === 'pixel') {
          const copy = cloneCanvas(cel), c = ctx2d(cel);
          c.clearRect(0, 0, d.width, d.height);
          c.drawImage(copy, Math.round(dx), Math.round(dy));
          d.updateFlag(l.id, d.frames[fi].id);
        } else for (const s of cel.shapes) s.pts = s.pts.map(([px, py]) => [px + dx, py + dy]);
      }
    });
    return text(`Contenu décalé de (${dx}, ${dy}) sur ${list.length} frame(s).`);
  },

  transform({ action, frame, layer, selection }) {
    if (selection) {
      requireDoc();
      need(selInfo(), 'Rien n’est sélectionné.');
      need(['flipH', 'flipV', 'rotCW', 'rotCCW'].includes(action), 'action : flipH, flipV, rotCW ou rotCCW.');
      editableLayer(app.layerIndex);
      Tl.transform(action);
      requestRender(); refreshUI();
      return text({ selection: selInfo() });
    }
    requireDoc();
    need(['flipH', 'flipV', 'rotCW', 'rotCCW'].includes(action), 'action : flipH, flipV, rotCW ou rotCCW.');
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = editableLayer(li), f = d.frames[fi];
    const W = d.width, H = d.height, cx = W / 2, cy = H / 2;
    const before = d.getCelData(l.id, f.id);
    if (d.mode === 'pixel') {
      const cel = d.getCel(l.id, f.id), copy = cloneCanvas(cel), c = ctx2d(cel);
      c.clearRect(0, 0, W, H);
      c.save();
      c.imageSmoothingEnabled = false;
      if (action === 'flipH') { c.translate(W, 0); c.scale(-1, 1); }
      else if (action === 'flipV') { c.translate(0, H); c.scale(1, -1); }
      else { c.translate(Math.floor(cx), Math.floor(cy)); c.rotate(action === 'rotCW' ? Math.PI / 2 : -Math.PI / 2); c.translate(-Math.floor(cx), -Math.floor(cy)); }
      c.drawImage(copy, 0, 0);
      c.restore();
    } else {
      const fn = { flipH: ([x, y]) => [2 * cx - x, y], flipV: ([x, y]) => [x, 2 * cy - y], rotCW: ([x, y]) => [cx - (y - cy), cy + (x - cx)], rotCCW: ([x, y]) => [cx + (y - cy), cy - (x - cx)] }[action];
      for (const s of d.getCel(l.id, f.id).shapes) s.pts = s.pts.map(fn);
    }
    pushHistory(celEntry(l.id, f.id, before, d.getCelData(l.id, f.id)));
    d.updateFlag(l.id, f.id);
    show(fi, li);
    return text(`Transformation ${action} appliquée.`);
  },

  copy_cel({ from_frame, to_frame, from_layer, to_layer }) {
    requireDoc();
    const d = app.doc, ff = frameIdx(from_frame), tf = frameIdx(to_frame);
    const fl = layerIdx(from_layer), tl = layerIdx(to_layer ?? fl), target = editableLayer(tl);
    structural(() => {
      const src = d.cels.get(d.key(d.layers[fl].id, d.frames[ff].id));
      const key = d.key(target.id, d.frames[tf].id);
      if (src) { d.cels.set(key, d.copyCel(src)); d.updateFlag(target.id, d.frames[tf].id); }
      else { d.cels.delete(key); d.flags.delete(key); }
      app.frameIndex = tf; app.layerIndex = tl;
    });
    return text(`Cel copiée de (frame ${ff}, calque ${fl}) vers (frame ${tf}, calque ${tl}).`);
  },

  move_frame({ frame, to }) {
    requireDoc();
    const d = app.doc, i = frameIdx(frame), j = frameIdx(to);
    structural(() => { const [f] = d.frames.splice(i, 1); d.frames.splice(j, 0, f); app.frameIndex = j; });
    return text(`Frame ${i} déplacée en position ${j}.`);
  },

  set_layer({ layer, name, visible, locked, opacity, blend }) {
    requireDoc();
    const li = layerIdx(layer);
    structural(() => {
      const l = app.doc.layers[li];
      if (name !== undefined) l.name = String(name).slice(0, 40);
      if (visible !== undefined) l.visible = !!visible;
      if (locked !== undefined) l.locked = !!locked;
      if (opacity !== undefined) l.opacity = Math.max(0, Math.min(1, +opacity > 1 ? +opacity / 100 : +opacity));
      if (blend !== undefined) {
        need(blend === 'normal' || BLEND_MODES.some((b) => b[0] === blend), `blend : ${BLEND_MODES.map((b) => b[0]).join(', ')}.`);
        if (blend === 'normal') delete l.blend; else l.blend = blend;
      }
    });
    const l = app.doc.layers[li];
    return text({ index: li, nom: l.name, visible: l.visible, verrouille: l.locked, opacite: l.opacity, fusion: l.blend || 'normal' });
  },

  delete_layer({ layer }) {
    requireDoc();
    const d = app.doc, li = layerIdx(layer);
    need(d.layers.length > 1, 'Il faut garder au moins un calque.');
    structural(() => { d.removeCels({ layerId: d.layers[li].id }); d.layers.splice(li, 1); app.layerIndex = Math.max(0, Math.min(app.layerIndex, d.layers.length - 1)); });
    return text({ ok: true, calques: d.layers.map((l, i) => `${i}: ${l.name}`) });
  },

  move_layer({ layer, to }) {
    requireDoc();
    const d = app.doc, i = layerIdx(layer);
    need(to !== undefined && to !== null && to !== '' && Number.isFinite(+to), `to : la nouvelle position du calque (de 0 à ${d.layers.length - 1}).`);
    const j = Math.max(0, Math.min(d.layers.length - 1, Math.round(+to)));
    structural(() => { const [l] = d.layers.splice(i, 1); d.layers.splice(j, 0, l); app.layerIndex = j; });
    return text({ calques: d.layers.map((l, k) => `${k}: ${l.name}`) });
  },

  merge_down({ layer }) {
    requireDoc();
    const li = layerIdx(layer);
    need(li > 0, 'Ce calque est déjà tout en bas.');
    app.layerIndex = li;
    A.mergeDown();
    return text({ calques: app.doc.layers.map((l, k) => `${k}: ${l.name}`) });
  },

  async set_colors({ primary, secondary }) {
    if (ghostOn()) await clickOn('#sidepanel .colorpair');
    if (primary) A.setColor(primary === 'transparent' ? 'transparent' : normalizeHex(primary) || primary);
    if (secondary) A.setColor(secondary === 'transparent' ? 'transparent' : normalizeHex(secondary) || secondary, true);
    return text({ principale: app.color, secondaire: app.color2 });
  },

  set_palette({ colors, name, preset }) {
    if (preset) { need(PALETTES[preset], `Palettes disponibles : ${Object.keys(PALETTES).join(', ')}`); A.loadPalette(preset); return text({ palette: app.palette }); }
    need(Array.isArray(colors) && colors.length, 'colors : liste de couleurs, ou preset : nom de palette.');
    app.palette = colors.map((c) => normalizeHex(c)).filter(Boolean).slice(0, 64);
    app.paletteName = name || 'Palette de Claude';
    refreshUI();
    return text({ palette: app.palette });
  },

  async set_onion({ enabled, before, after }) {
    requireDoc();
    if (ghostOn()) await clickOn('.tl-controls .icon-btn[title^="Pelure"]');
    if (enabled !== undefined) app.onion.enabled = !!enabled;
    if (before !== undefined) app.onion.before = Math.max(0, Math.min(5, Math.round(before)));
    if (after !== undefined) app.onion.after = Math.max(0, Math.min(5, Math.round(after)));
    requestRender(); refreshUI();
    return text(app.onion);
  },

  set_grid({ show: visible, major, step, style, snap }) {
    requireDoc();
    if (visible !== undefined) app.showGrid = !!visible;
    if (major !== undefined) app.gridMajor = Math.max(0, Math.round(major));
    if (step !== undefined) app.grid.step = Math.max(0, Math.round(step));
    if (style === 'lines' || style === 'dots') app.grid.style = style;
    if (snap !== undefined) app.grid.snap = !!snap;
    requestRender(); refreshUI();
    return text({ affichee: app.showGrid, grande_grille: app.gridMajor, pas: app.grid.step, style: app.grid.style, magnetisme: app.grid.snap });
  },

  resize_canvas({ width, height, anchor = 'center' }) {
    requireDoc();
    need(width >= 1 && height >= 1 && width <= 4096 && height <= 4096, 'Taille invalide (1 à 4096).');
    structural(() => app.doc.resize(Math.round(width), Math.round(height), anchor === 'topleft' ? 'topleft' : 'center'));
    fitView();
    return text({ largeur: app.doc.width, hauteur: app.doc.height });
  },

  async adjust_image({ frame, layer, ...opts }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = editableLayer(li), f = d.frames[fi];
    const o = { brightness: 100, contrast: 100, saturate: 100, hue: 0, blur: 0, grayscale: false, sepia: false, invert: false, palette: false, flipH: false, flipV: false, ...opts };
    const before = d.getCelData(l.id, f.id);
    if (d.mode === 'pixel') {
      const cel = d.getCel(l.id, f.id), out = renderAdjust(cloneCanvas(cel), o), c = ctx2d(cel);
      c.clearRect(0, 0, d.width, d.height);
      c.drawImage(out, 0, 0);
      d.updateFlag(l.id, f.id);
    } else {
      const imgs = d.getCel(l.id, f.id).shapes.filter((s) => s.img);
      need(imgs.length, 'Aucune image sur cette cel (en mode dessin, adjust_image modifie les images importées).');
      for (const s of imgs) {
        const im = new Image();
        im.src = s.img;
        await im.decode();
        const src = makeCanvas(s.iw, s.ih);
        ctx2d(src).drawImage(im, 0, 0, s.iw, s.ih);
        s.img = renderAdjust(src, o).toDataURL('image/png');
      }
    }
    pushHistory(celEntry(l.id, f.id, before, d.getCelData(l.id, f.id)));
    show(fi, li);
    return text('Image modifiée.');
  },

  tween({ from, to, count = 3, layer }) {
    requireDoc();
    requireMode('vector');
    const d = app.doc, a = frameIdx(from), b = frameIdx(to);
    need(a !== b, 'from et to doivent être deux frames différentes.');
    count = Math.max(1, Math.min(60, Math.round(count)));
    const layers = layer === undefined ? d.layers : [d.layers[layerIdx(layer)]];
    let skipped = 0;
    structural(() => {
      const fa = d.frames[a], fb = d.frames[b];
      const news = Array.from({ length: count }, () => d.makeFrame());
      d.frames.splice(a + 1, 0, ...news);
      news.forEach((nf, k) => {
        const t = (k + 1) / (count + 1);
        for (const l of layers) {
          const A0 = d.cels.get(d.key(l.id, fa.id))?.shapes || [], B0 = d.cels.get(d.key(l.id, fb.id))?.shapes || [];
          const out = A0.map((sa, i) => {
            const sb = B0[i];
            if (!sb || sb.pts.length !== sa.pts.length) { if (k === 0) skipped++; return structuredClone(sa); }
            const lerp = (u, v) => u + (v - u) * t;
            return { ...structuredClone(sa), id: undefined, pts: sa.pts.map((p, j) => [lerp(p[0], sb.pts[j][0]), lerp(p[1], sb.pts[j][1])]), width: lerp(sa.width || 0, sb.width || 0) };
          }).map((sh) => (sh.img ? { ...sh, id: newId() } : normalizeShape(sh))).filter(Boolean);
          if (out.length) d.cels.set(d.key(l.id, nf.id), { shapes: out });
        }
      });
      app.frameIndex = a + 1;
    });
    return text(`${count} frame(s) intermédiaire(s) créée(s) après la frame ${a}.` + (skipped ? ` ${skipped} forme(s) recopiée(s) sans interpolation (pas d'équivalent avec le même nombre de points dans la frame ${b}).` : ' Les formes sont associées dans l’ordre : la forme n de from glisse vers la forme n de to.'));
  },

  redo({ steps = 1 }) {
    requireDoc();
    for (let i = 0; i < Math.max(1, Math.min(50, steps)); i++) redo();
    return text('Rétabli.');
  },

  // ======================================================== animation par le code (pixel art)
  async animate_code({ code, target = 'layers', from = 'current', set_fps = true, dry_run = false, discard_changes }) {
    needHand();
    need(code, 'code : le script JavaScript (voir la description de l’outil).');
    if (target !== 'project') { requireDoc(); requireMode('pixel'); }
    need(['layers', 'replace', 'project'].includes(target), "target : 'layers', 'replace' ou 'project'.");
    const r = await runCode(code);
    if (r.error) return { content: [{ type: 'text', text: `Erreur${r.error.line ? ` ligne ${r.error.line}` : ''} : ${r.error.message}${r.logs?.length ? '\nlog : ' + r.logs.join('\n') : ''}` }], isError: true };
    const info = { frames: r.n, taille: `${r.W}×${r.H}`, fps: r.fps, calques: r.order, log: r.logs?.length ? r.logs : undefined };
    if (dry_run) return text({ essai: info });
    if (target === 'project' || !app.doc || onStart()) guardDirty(discard_changes);
    const old = new Set(target === 'project' ? [] : app.doc.layers.map((l) => l.id));
    if (target === 'replace') old.delete(curLayer().id);
    const done = await applyCodeResult(r, { dest: target, from, setFps: set_fps });
    need(done, 'Annulé (projet non enregistré ?).');
    await revealFrames(done.debut, done.frames, app.doc.layers.map((l) => l.id).filter((id) => !old.has(id)));
    return text({ ...info, ajoute: done, conseil: 'Vérifie avec get_frame_image.' });
  },

  // ======================================================== sélections, réglages, presets
  select_area({ x = 0, y = 0, w, h, mode = 'replace', frame, layer }) {
    requireDoc();
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer);
    show(fi, li);
    w = w ?? d.width - x; h = h ?? d.height - y;
    if (d.mode === 'pixel') {
      const arr = new Uint8Array(d.width * d.height);
      for (let j = Math.max(0, y); j < Math.min(d.height, y + h); j++) for (let i = Math.max(0, x); i < Math.min(d.width, x + w); i++) arr[j * d.width + i] = 1;
      setSelectionArray(arr, mode);
      if (app.tool !== 'wand' && app.tool !== 'pointer') setTool('select');
      return text({ selection: selInfo() });
    }
    // dessin : les formes qui touchent le rectangle
    const cel = d.getCel(d.layers[li].id, d.frames[fi].id);
    const hit = cel.shapes.filter((sh) => { const b = bbox(sh); return b.x < x + w && b.x + b.w > x && b.y < y + h && b.y + b.h > y; }).map((sh) => sh.id);
    if (mode === 'replace') app.vsel = new Set(hit);
    else if (mode === 'add') hit.forEach((id) => app.vsel.add(id));
    else hit.forEach((id) => app.vsel.delete(id));
    setTool('pointer');
    requestRender(); refreshUI();
    return text({ selection: selInfo() });
  },

  magic_wand({ x, y, mode: wandMode = 'object', tolerance = 30, contiguous = true, all_layers = false, combine = 'replace', frame, layer }) {
    requireDoc();
    requireMode('pixel');
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer);
    need(x >= 0 && y >= 0 && x < d.width && y < d.height, 'Point hors du dessin.');
    show(fi, li);
    const m = { object: 'object', objet: 'object', part: 'part', partie: 'part', color: 'color', couleur: 'color' }[wandMode];
    need(m, "mode : 'object' (tout l'objet), 'part' (une partie avec ses ombres) ou 'color' (même couleur).");
    const reg = wandRegion(Math.floor(x), Math.floor(y), { ...app, wandMode: m, wandTol: Math.max(0, Math.min(100, tolerance)), wandContig: contiguous !== false, wandAll: !!all_layers });
    setSelectionArray(reg, combine);
    setTool('wand');
    return text({ selection: selInfo(), conseil: 'Utilise move_selection, resize_selection, transform (selection: true), selection_action ou save_preset (source: selection).' });
  },

  move_selection({ dx = 0, dy = 0, x, y }) {
    requireDoc();
    const s0 = selInfo();
    need(s0, 'Rien n’est sélectionné : utilise select_area ou magic_wand.');
    if (x !== undefined || y !== undefined) { dx = (x ?? s0.x) - s0.x; dy = (y ?? s0.y) - s0.y; }
    if (!app.allLayers) editableLayer(app.layerIndex);
    Tl.nudge(Math.round(dx), Math.round(dy));
    requestRender(); refreshUI();
    return text({ selection: selInfo(), conseil: app.mode === 'pixel' ? 'La sélection est « en main » : elle se pose avec selection_action commit (ou toute autre action de dessin).' : undefined });
  },

  resize_selection({ width, height, keep_ratio = false }) {
    requireDoc();
    const s0 = selInfo();
    need(s0, 'Rien n’est sélectionné.');
    if (!app.allLayers) editableLayer(app.layerIndex);
    if (app.mode === 'pixel') {
      Tl.nudge(0, 0); // prend la sélection en main
      const f = app.floating;
      let w = Math.round(width ?? f.canvas.width), h = Math.round(height ?? f.canvas.height);
      if (keep_ratio && width && !height) h = Math.round((f.canvas.height * w) / f.canvas.width);
      if (keep_ratio && height && !width) w = Math.round((f.canvas.width * h) / f.canvas.height);
      need(w >= 1 && h >= 1 && w <= 4096 && h <= 4096, 'Taille invalide.');
      Tl.scaleFloat(f, w, h);
      app.sel = { x: f.x, y: f.y, w, h, mask: f.mask || null };
    } else {
      const d = app.doc, cel = d.getCel(curLayer().id, d.frames[app.frameIndex].id), sel = cel.shapes.filter((sh) => app.vsel.has(sh.id));
      const before = structuredClone(cel.shapes);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const sh of sel) { const b = bbox(sh); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
      const kx = width ? width / Math.max(1, x1 - x0) : height && keep_ratio ? height / Math.max(1, y1 - y0) : 1;
      const ky = height ? height / Math.max(1, y1 - y0) : keep_ratio ? kx : 1;
      for (const sh of sel) { sh.pts = sh.pts.map(([px, py]) => [x0 + (px - x0) * kx, y0 + (py - y0) * ky]); if (sh.width) sh.width *= Math.sqrt(kx * ky); }
      pushHistory(celEntry(curLayer().id, d.frames[app.frameIndex].id, before, structuredClone(cel.shapes)));
    }
    requestRender(); refreshUI();
    return text({ selection: selInfo() });
  },

  selection_action({ action, x, y }) {
    requireDoc();
    const a = String(action || '');
    const fn = {
      copy: () => Tl.copySel(true), cut: () => Tl.cutSel(), delete: () => Tl.deleteSel(), deselect: () => Tl.deselect(),
      select_all: () => Tl.selectAll(), commit: () => { commitFloating(); requestRender(); },
      duplicate: () => { need(Tl.copySel(true), 'Rien n’est sélectionné.'); Tl.paste(); },
      paste: () => { need(app.clipboard, 'Le presse-papiers est vide (copy ou cut d’abord).'); Tl.paste(); },
    }[a];
    need(fn, "action : copy, cut, paste, duplicate, delete, select_all, deselect ou commit (poser la sélection en main).");
    if (['cut', 'delete', 'paste', 'duplicate'].includes(a)) editableLayer(app.layerIndex);
    fn();
    if ((a === 'paste' || a === 'duplicate') && (x !== undefined || y !== undefined)) {
      const s0 = selInfo();
      if (s0) Tl.nudge(Math.round((x ?? s0.x) - s0.x), Math.round((y ?? s0.y) - s0.y));
    }
    refreshUI();
    return text({ fait: a, selection: selInfo() });
  },

  set_drawing_options({ symmetry_h, symmetry_v, pixel_perfect, tile, pixel_brush, vector_brush, size, tool, wand_mode, wand_tolerance }) {
    requireDoc();
    const save = (k, v) => { try { localStorage.setItem('animotion.' + k, v); } catch {} };
    if (symmetry_h !== undefined) { app.symH = !!symmetry_h; save('symH', app.symH ? '1' : '0'); }
    if (symmetry_v !== undefined) { app.symV = !!symmetry_v; save('symV', app.symV ? '1' : '0'); }
    if (pixel_perfect !== undefined) { app.pixelPerfect = !!pixel_perfect; save('pixelPerfect', app.pixelPerfect ? '1' : '0'); }
    if (tile !== undefined) {
      const t = { none: '', non: '', false: '', '': '', x: 'x', y: 'y', xy: 'xy', both: 'xy', true: 'xy' }[String(tile)];
      need(t !== undefined, "tile : 'none', 'x', 'y' ou 'xy'.");
      app.tile = app.mode === 'pixel' ? t : '';
    }
    if (pixel_brush !== undefined) { need(PIXEL_BRUSHES.some((b) => b[0] === pixel_brush), 'pixel_brush : ' + PIXEL_BRUSHES.map((b) => b[0]).join(', ')); app.pixelBrush = pixel_brush; save('pixelBrush', pixel_brush); }
    if (vector_brush !== undefined) { need(VECTOR_BRUSHES.some((b) => b[0] === vector_brush), 'vector_brush : ' + VECTOR_BRUSHES.map((b) => b[0]).join(', ')); app.vectorBrush = vector_brush; save('vectorBrush', vector_brush); }
    if (size !== undefined) A.setSize(size);
    if (wand_mode !== undefined) app.wandMode = { object: 'object', part: 'part', color: 'color' }[wand_mode] || app.wandMode;
    if (wand_tolerance !== undefined) app.wandTol = Math.max(0, Math.min(100, +wand_tolerance));
    if (tool !== undefined) { need(TOOL_DEFS[tool], 'tool : ' + Object.keys(TOOL_DEFS).join(', ')); setTool(tool); }
    requestRender(); refreshUI();
    return text(summary().reglages_dessin);
  },

  duplicate_layer({ layer }) {
    requireDoc();
    show(app.frameIndex, layerIdx(layer));
    A.duplicateLayer();
    return text({ calque: app.layerIndex, nom: curLayer().name });
  },

  async import_image({ path, x, y, width, height, frame, layer }) {
    requireDoc();
    need(path, 'path : chemin de l’image (png, jpg, gif, webp…).');
    const d = app.doc, fi = frameIdx(frame), li = layerIdx(layer), l = editableLayer(li), f = d.frames[fi];
    let file;
    try { file = await readPath(path); } catch (e) { throw new UserError('Fichier illisible : ' + (e.message || e)); }
    const url = await bytesToDataURL(file.bytes, mimeFromName(file.name));
    const img = await loadImage(url);
    let w = width || img.width, h = height || img.height;
    if (width && !height) h = Math.round((img.height * width) / img.width);
    if (height && !width) w = Math.round((img.width * height) / img.height);
    const px = x ?? Math.round((d.width - w) / 2), py = y ?? Math.round((d.height - h) / 2);
    show(fi, li);
    if (d.mode === 'pixel') {
      const c = ctx2d(d.getCel(l.id, f.id)), before = c.getImageData(0, 0, d.width, d.height);
      c.imageSmoothingEnabled = false;
      c.drawImage(img, px, py, w, h);
      pushHistory(celEntry(l.id, f.id, before, c.getImageData(0, 0, d.width, d.height)));
      d.updateFlag(l.id, f.id);
    } else {
      const cel = d.getCel(l.id, f.id), before = structuredClone(cel.shapes);
      cel.shapes.push({ id: newId(), img: url, iw: img.width, ih: img.height, pts: [[px, py], [px + w, py], [px + w, py + h], [px, py + h]] });
      pushHistory(celEntry(l.id, f.id, before, structuredClone(cel.shapes)));
    }
    requestRender(); refreshUI();
    return text({ image: file.name, x: px, y: py, largeur: w, hauteur: h });
  },

  list_presets() {
    return text(P.getPresets().map((p) => ({ id: p.id, nom: p.name, type: p.scene ? 'scene' : p.kind === 'fond' ? 'fond' : 'element', mode: p.mode, taille: `${p.w}×${p.h}`, info: P.presetInfo(p) || undefined })));
  },

  async save_preset({ source = 'selection', name, kind }) {
    requireDoc();
    need(['selection', 'layer', 'frame'].includes(source), "source : 'selection', 'layer' (le calque actuel) ou 'frame' (toute l’image : tous les calques et toutes les frames).");
    const p = await P.createPreset(source, name || (source === 'selection' ? 'Élément' : 'Scène'), kind);
    need(p, source === 'selection' ? 'Rien n’est sélectionné.' : 'Il n’y a rien à enregistrer.');
    return text({ preset: p.name, id: p.id, type: p.scene ? 'scene' : p.kind, info: P.presetInfo(p) || undefined });
  },

  async insert_preset({ preset, where = 'layer', all_frames }) {
    requireDoc();
    const list = P.getPresets(), p = list.find((x) => x.id === preset) || list.find((x) => x.name.toLowerCase() === String(preset || '').toLowerCase());
    need(p, `Preset « ${preset} » introuvable. Presets : ${list.map((x) => x.name).join(', ') || 'aucun'}.`);
    need(['layer', 'here'].includes(where), "where : 'layer' (nouveaux calques) ou 'here' (dans le calque actuel).");
    await P.insertPreset(p, where, all_frames ?? null);
    return text({ ajoute: p.name, calques: app.doc.layers.map((l, i) => `${i}: ${l.name}`), frames: app.doc.frames.length, selection: selInfo() });
  },

  delete_preset({ preset }) {
    const list = P.getPresets(), p = list.find((x) => x.id === preset) || list.find((x) => x.name.toLowerCase() === String(preset || '').toLowerCase());
    need(p, `Preset « ${preset} » introuvable.`);
    P.removePreset(p.id);
    return text({ supprime: p.name, restants: P.getPresets().length });
  },

  set_view({ zoom }) {
    requireDoc();
    if (zoom === 'fit' || zoom === undefined) fitView();
    else setZoom(Math.max(0.05, Math.min(64, +zoom)));
    return text({ zoom: app.zoom });
  },
};

// montage vidéo : actions dans mcp-montage.js
Object.assign(TOOLS, montageTools({ need, text, guardDirty, documentsPath }));

// ces actions travaillent sur la sélection « en main » : on ne la pose pas avant
const KEEP_FLOATING = new Set(['get_state', 'get_frame_image', 'read_frame', 'move_selection', 'resize_selection', 'selection_action', 'transform', 'save_preset', 'list_presets', 'set_drawing_options']);

// boutons « cliqués » par la souris fantôme avant certaines actions
const GHOST_CLICK = {
  add_frames: '.tl-controls .icon-btn[title^="Nouvelle frame"]',
  delete_frame: '.tl-controls .icon-btn[title^="Supprimer la frame"]',
  add_layer: '#timeline .corner .mini-btn',
  play: '.tl-controls .icon-btn.play',
  export: '#exportTop',
  undo: '.rbtn[title^="Annuler"]',
  redo: '.rbtn[title^="Rétablir"]',
  set_timing: '.tl-fps input',
  resize_canvas: '#tabbar .tab:nth-child(7)',
  save_project: '#tabbar .tab.file',
};

// ---------------------------------------------------------- Badge « Claude pilote Animotion »
let badgeTimer = null;
function badge(tool) {
  let b = document.getElementById('mcpBadge');
  if (!b) {
    b = el('div', 'mcp-badge');
    b.id = 'mcpBadge';
    document.body.appendChild(b);
  }
  b.innerHTML = `<span class="dot"></span> Claude pilote Animotion <span class="muted">· ${escapeHtml(tool)}</span>`;
  b.classList.add('show');
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => b.classList.remove('show'), 4000);
}

/** Exécute une action de Claude et renvoie la réponse MCP (aussi utilisée par les tests) */
// ---------------------------------------------------------- tâches de fond (longs exports)
// Claude n'attend jamais plus de JOB_WAIT : au-delà, il reçoit un numéro de tâche et suit l'avancement avec
// job_status. Avant, un long export dépassait le délai et Claude ne savait plus où il en était.
const JOB_WAIT = () => globalThis.__jobWait ?? 40000;
const BACKGROUND = new Set(['export', 'montage_export']);
const jobs = new Map();
let jobSeq = 0, runningJob = null;
// pendant une tâche de fond, seules les lectures sont permises (enregistrer ou modifier en même temps a fait planter l'appli)
const READ_ONLY = /^(get_|list_|read_|job_status$|app_health$|montage_state$|montage_list$|montage_frame_image$)/;
const pct = (q) => Math.round(Math.max(0, Math.min(1, q || 0)) * 100);
function jobInfo(j) {
  const base = { tache: j.id, outil: j.tool, duree_s: Math.round(((j.end || Date.now()) - j.start) / 1000) };
  if (j.state === 'running') return { ...base, statut: 'en cours', ...(progressState.open ? { avancement: `${pct(progressState.q)} %`, etape: progressState.text || undefined } : {}), conseil: 'Rappelle job_status dans 20 à 60 s.' };
  if (j.state === 'error') return { ...base, statut: 'échec', erreur: j.error };
  return { ...base, statut: 'terminé', resultat: j.result };
}

export async function runTool(tool, args) {
  try {
    const fn = TOOLS[tool];
    need(fn, `Outil inconnu : ${tool}`);
    if (runningJob && !READ_ONLY.test(tool)) {
      const i = jobInfo(runningJob);
      throw new UserError(`Une tâche de fond est en cours (${i.outil}, tâche ${i.tache}${i.avancement ? ', ' + i.avancement : ''}) : attends qu'elle finisse avant d'enregistrer ou de modifier quoi que ce soit (suis-la avec job_status).`);
    }
    if (BACKGROUND.has(tool)) return await runJob(tool, fn, args || {});
    if (!KEEP_FLOATING.has(tool)) {
      commitFloating();
      if (tool !== 'play' && tool !== 'montage_play') A.stopPlay();
    }
    badge(tool);
    if (ghostOn() && GHOST_CLICK[tool]) await clickOn(GHOST_CLICK[tool]);
    return await runJob(tool, fn, args || {});
  } catch (e) {
    return { content: [{ type: 'text', text: e instanceof UserError ? e.message : 'Erreur : ' + (e.message || e) }], isError: true };
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
/** Fenêtres de question ouvertes dans l'appli (les barres de progression ne comptent pas) */
const dialogs = () => [...document.querySelectorAll('#modalRoot .modal-overlay')].filter((o) => !o.querySelector('.progress'));
const DIALOG_WAIT = () => globalThis.__dialogWait ?? 3000;
const JOB_MAX = () => globalThis.__jobMax ?? 300000; // au-delà, une action ordinaire (pas un export) ne bloque plus les suivantes

/** Lance une action et la surveille : Claude reçoit toujours une réponse rapide, même si l'action traîne ou attend un clic */
async function runJob(tool, fn, args) {
  const isExport = BACKGROUND.has(tool);
  if (isExport) {
    commitFloating();
    A.stopPlay();
    badge(tool);
  }
  const j = { id: ++jobSeq, tool, start: Date.now(), state: 'running' };
  const seen = new Set(dialogs());
  let raw = null;
  if (isExport) { jobs.set(j.id, j); runningJob = j; }
  const done = (async () => {
    try {
      const r = (raw = await fn(args));
      if (r?.isError) { j.state = 'error'; j.error = r.content?.[0]?.text; }
      else { j.state = 'done'; j.result = r?.content?.[0]?.text ? (() => { try { return JSON.parse(r.content[0].text); } catch { return r.content[0].text; } })() : isExport ? r : 'Terminé.'; }
    } catch (e) {
      j.state = 'error';
      j.error = e instanceof UserError ? e.message : 'Erreur : ' + (e.message || e);
    } finally {
      j.end = Date.now();
      if (runningJob === j) runningJob = null;
    }
  })();
  let asked = 0, question = null;
  while (j.state === 'running' && Date.now() - j.start < JOB_WAIT()) {
    await Promise.race([done, sleepMs(300)]);
    if (j.state !== 'running') break;
    const box = dialogs().find((o) => !seen.has(o));
    if (!box) asked = 0;
    else if (!asked) asked = Date.now();
    else if (Date.now() - asked >= DIALOG_WAIT()) { question = box.querySelector('h2')?.textContent || 'question'; break; }
  }
  if (j.state === 'error') return raw?.isError ? raw : { content: [{ type: 'text', text: j.error }], isError: true };
  if (j.state === 'done') return isExport ? text(j.result) : raw;
  // pas finie : elle continue en tâche de fond, suivie avec job_status
  if (!isExport && !READ_ONLY.test(tool)) {
    jobs.set(j.id, j);
    runningJob ||= j;
    setTimeout(() => { if (runningJob === j) runningJob = null; }, JOB_MAX());
  }
  if (question) {
    return { content: [{ type: 'text', text: `Animotion affiche la fenêtre « ${question} » et l'action (${tool}) n'est pas finie : elle attend sans doute la réponse de l'utilisateur. Demande-lui d'y répondre dans Animotion${jobs.has(j.id) ? `, puis vérifie avec job_status (tâche ${j.id})` : ''}. Ne renvoie pas l'action.` }], isError: true };
  }
  if (!jobs.has(j.id)) return { content: [{ type: 'text', text: `${tool} prend trop de temps, sa réponse est abandonnée. Rien n'a été modifié : tu peux réessayer plus tard.` }], isError: true };
  return text({ ...jobInfo(j), info: isExport ? 'Cet export est long : il continue en arrière-plan.' : "Cette action est longue : elle continue en arrière-plan. Ne la renvoie pas, suis-la avec job_status." });
}

export function initMcp() {
  if (!isTauri || !T.event) return;
  T.event
    .listen('mcp-call', async (ev) => {
      const { id, tool, args } = ev.payload || {};
      // accusé de réception : false = l'appli a déjà répondu « occupée » à Claude, l'action ne doit donc plus se faire
      if ((await T.core.invoke('mcp_ack', { id }).catch(() => true)) === false) return;
      const res = await runTool(tool, args);
      try {
        await T.core.invoke('mcp_reply', { id, payload: JSON.stringify(res) });
      } catch {}
    })
    // l'écoute est en place : les actions de Claude en attente (appli lancée par Claude) peuvent partir
    .then(() => T.core.invoke('mcp_ready'))
    .catch(() => {});
}

// ---------------------------------------------------------- Connexion à Claude Desktop
export async function showMcpSetup() {
  let exe = 'C:\\chemin\\vers\\Animotion.exe';
  if (isTauri) {
    try { exe = await T.core.invoke('mcp_exe_path'); } catch {}
  }
  const cfg = JSON.stringify({ mcpServers: { animotion: { command: exe, args: ['--mcp'] } } }, null, 2);
  const box = el('div', 'claude-help');
  box.innerHTML = `
    <p>Une fois connecté, tu peux demander à <b>Claude Desktop</b> : <i>« crée un slime de 16×16 qui saute en 6 frames et exporte un GIF »</i>, et il pilote Animotion sous tes yeux. Tout ce qu’il fait s’annule avec Ctrl+Z.</p>
    <ol class="steps">
      <li>Clique sur <b>Connecter automatiquement</b> (ou copie la configuration ci-dessous dans <code>claude_desktop_config.json</code>).</li>
      <li><b>Quitte complètement Claude Desktop</b> (clic droit sur son icône près de l’horloge → Quitter) puis relance-le.</li>
      <li>Dans une conversation, l’outil « animotion » apparaît : demande-lui une animation !</li>
    </ol>
    <div class="ch-row"><b>Configuration manuelle</b><span class="muted">Claude Code : <code>claude mcp add animotion -- "${escapeHtml(exe)}" --mcp</code></span></div>
    <textarea class="ch-prompt" readonly>${escapeHtml(cfg)}</textarea>
    <p class="muted">Si tu déplaces Animotion.exe, reconnecte-le ici.</p>`;
  const choice = await modal({
    title: 'Connecter Animotion à Claude Desktop',
    content: box,
    wide: true,
    buttons: [{ label: 'Fermer', value: null }, ...(isTauri ? [{ label: 'Connecter automatiquement', value: 'install', primary: true }] : [])],
  });
  if (choice !== 'install') return;
  try {
    const files = await T.core.invoke('mcp_install');
    await modal({
      title: 'Animotion est connecté',
      content: `<p>Configuration ajoutée dans :</p><p><code>${files.map(escapeHtml).join('</code><br><code>')}</code></p><p>Maintenant, <b>quitte complètement Claude Desktop</b> et relance-le. Ensuite, demande-lui une animation</p>
        <p class="muted">Si « animotion » n’apparaît toujours pas dans Claude Desktop › Paramètres › Application de bureau › Extensions › Serveurs MCP locaux : clique là-bas sur « Modifier la configuration » et colle la configuration manuelle de cette fenêtre.</p>`,
      buttons: [{ label: 'Compris !', value: true, primary: true }],
    });
  } catch (e) {
    toast('Connexion impossible : ' + e, 'error', 7000);
  }
}
