import { makeCanvas, ctx2d, loadImage } from './util.js';

// ---------------------------------------------------------- cels pixel compressées en mémoire
// Un projet pixel art de 512×512 sur 3 calques × 150 frames prend plus d'1 Go si chaque cel reste une image
// décompressée : à l'ouverture, l'appli plantait. On garde donc les cels compressées (le pixel art fait de
// grands aplats : une cel de 1 Mo tient en quelques Ko) et on ne décompresse que celles qu'on utilise.
// La compression est synchrone et très rapide (1 à 2 ms par cel), donc invisible pour le reste du code.
// pixels décompressés gardés prêts (au-delà : on recompresse les plus anciennes) ; plus large sur un PC bien équipé,
// pour passer d'une frame à l'autre sans tout redécompresser sur les gros projets
const MEM_GB = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 4;
let HOT_BUDGET = 160 * 1024 * 1024; // (MEM_GB gardé pour plus tard : 320 Mo pesait trop avec un montage ouvert)
let KEEP_RECENT = 32; // les cels utilisées pendant les 32 derniers accès ne sont jamais recompressées

/** Cel compressée (immuable) : { packed, w, h, empty, rle | raw } */
export function packPixels(img) {
  const P = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height), n = P.length;
  const cap = n >> 1; // au-delà (image très détaillée), on garde les pixels bruts
  let out = new Uint32Array(Math.min(cap, 4096)), o = 0, empty = true, i = 0;
  while (i < n) {
    const v = P[i];
    let j = i + 1;
    while (j < n && P[j] === v) j++;
    if (v >>> 24) empty = false;
    if (o + 2 > out.length) {
      if (o + 2 > cap) return { packed: true, w: img.width, h: img.height, empty: false, raw: P.slice() };
      const g = new Uint32Array(Math.min(cap, out.length * 2));
      g.set(out);
      out = g;
    }
    out[o++] = j - i;
    out[o++] = v;
    i = j;
  }
  return empty ? { packed: true, w: img.width, h: img.height, empty: true } : { packed: true, w: img.width, h: img.height, empty: false, rle: out.slice(0, o) };
}
export function packCanvas(c) {
  return packPixels(ctx2d(c).getImageData(0, 0, c.width, c.height));
}
/** Cel compressée → nouveau canvas */
export function unpackCel(p) {
  const c = makeCanvas(p.w, p.h);
  if (p.empty) return c;
  const img = new ImageData(p.w, p.h), D = new Uint32Array(img.data.buffer);
  if (p.raw) D.set(p.raw);
  else for (let k = 0, o = 0; k < p.rle.length; k += 2) { D.fill(p.rle[k + 1], o, o + p.rle[k]); o += p.rle[k]; }
  ctx2d(c).putImageData(img, 0, 0);
  return c;
}
const isPacked = (c) => !!(c && c.packed);
/** Réglage pour les tests (budget minuscule = compressions permanentes) */
export function setCelBudget(bytes, keep) {
  HOT_BUDGET = bytes;
  KEEP_RECENT = keep;
}
/** Canvas d'une cel sans la garder décompressée (lecture ponctuelle : enregistrement, redimensionnement…) */
const asCanvas = (c) => (isPacked(c) ? unpackCel(c) : c);

/**
 * Les cels du document. Pour tout le code, c'est une Map normale : get() renvoie toujours un canvas prêt à
 * l'emploi (décompressé à la demande). Les parcours (for…of, entries) voient les valeurs brutes.
 */
// Une seule liste des cels décompressées pour TOUS les documents ouverts (dessin + scènes du montage) :
// le plafond de mémoire est partagé, il ne se multiplie pas avec le nombre de scènes.
const HOT = new Map(); // "storeId|clé" → [store, clé, dernier accès, octets]
let TICK = 0, HOT_BYTES = 0, STORES = 0;
function evictHot() {
  for (const [id, e] of HOT) {
    if (HOT_BYTES <= HOT_BUDGET || TICK - e[2] < KEEP_RECENT) break;
    HOT.delete(id);
    HOT_BYTES -= e[3];
    e[0].pack(e[1]);
  }
}

/**
 * Les cels d'un document. Pour tout le code, c'est une Map normale : get() renvoie toujours un canvas prêt à
 * l'emploi (décompressé à la demande). Les parcours (for…of, entries) voient les valeurs brutes.
 */
class CelStore extends Map {
  sid = ++STORES;
  get(k) {
    let c = super.get(k);
    if (isPacked(c)) {
      c = unpackCel(c);
      super.set(k, c);
    }
    if (c && c.getContext) {
      const id = this.sid + '|' + k, e = HOT.get(id);
      if (e) HOT.delete(id);
      else HOT_BYTES += c.width * c.height * 4;
      HOT.set(id, [this, k, ++TICK, c.width * c.height * 4]);
      evictHot();
    }
    return c;
  }
  /** Valeur brute (canvas ou cel compressée), sans décompresser */
  raw(k) {
    return super.get(k);
  }
  /** Recompresse une cel (appelé quand elle n'a pas servi depuis longtemps) */
  pack(k) {
    const c = super.get(k);
    if (c && c.getContext) super.set(k, packCanvas(c));
  }
  forget(k) {
    const e = HOT.get(this.sid + '|' + k);
    if (e) {
      HOT.delete(this.sid + '|' + k);
      HOT_BYTES -= e[3];
    }
  }
  delete(k) {
    this.forget(k);
    return super.delete(k);
  }
  clear() {
    for (const k of super.keys()) this.forget(k);
    super.clear();
  }
  /** Projet fermé : ses cels quittent la liste partagée des cels prêtes (la mémoire est rendue dès qu'il n'est plus utilisé) */
  releaseHot() {
    for (const k of super.keys()) this.forget(k);
  }
}

let counter = 0;
export const newId = () =>
  Date.now().toString(36).slice(-4) + (counter++).toString(36) + Math.random().toString(36).slice(2, 5);

export const TAG_COLORS = ['#ff5d73', '#ffb347', '#ffe066', '#5ad17a', '#4cc9f0', '#8c7bff', '#ff7ce0'];

export class Doc {
  constructor(mode, width, height, fps = 12) {
    this.mode = mode;
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.layers = []; // index 0 = calque du bas
    this.frames = [];
    this.cels = new CelStore(); // "layerId:frameId" -> canvas ou cel compressée (pixel) | {shapes} (vectoriel)
    this.flags = new Map(); // pixel : la cel contient-elle quelque chose ?
    this.stamps = new Map(); // pixel : numéro de version de chaque cel (change à chaque modification)
    this.tags = []; // tags d'animation : { id, name, color, from, to } (ids de frames, bornes incluses)
  }

  /**
   * Supprime des frames (numéros) avec leurs cels. Les tags se resserrent sur les frames qui restent
   * (un tag dont toutes les frames disparaissent est retiré).
   */
  removeFrames(indices) {
    const gone = new Set(indices.filter((i) => i >= 0 && i < this.frames.length));
    if (!gone.size) return;
    this.tags = (this.tags || []).filter((t) => {
      const r = this.tagRange(t);
      if (!r) return false;
      let a = r[0], b = r[1];
      while (a <= b && gone.has(a)) a++;
      while (b >= a && gone.has(b)) b--;
      if (a > b) return false;
      t.from = this.frames[a].id;
      t.to = this.frames[b].id;
      return true;
    });
    for (const i of gone) this.removeCels({ frameId: this.frames[i].id });
    this.frames = this.frames.filter((_, i) => !gone.has(i));
  }

  /** Frames couvertes par un tag : [début, fin] en numéros de frame, ou null si une borne a disparu */
  tagRange(t) {
    const a = this.frames.findIndex((f) => f.id === t.from), b = this.frames.findIndex((f) => f.id === t.to);
    if (a < 0 || b < 0) return null;
    return a <= b ? [a, b] : [b, a];
  }

  static create(mode, w, h, fps) {
    const d = new Doc(mode, w, h, fps);
    d.layers.push(d.makeLayer('Calque 1'));
    d.frames.push(d.makeFrame());
    return d;
  }

  makeLayer(name) {
    return { id: newId(), name, visible: true, locked: false, opacity: 1 };
  }
  makeFrame(duration = null) {
    return { id: newId(), duration };
  }
  key(l, f) {
    return l + ':' + f;
  }
  newCel() {
    return this.mode === 'pixel' ? makeCanvas(this.width, this.height) : { shapes: [] };
  }
  /**
   * Cel prête à être modifiée. Les cels gardées dans l'historique sont partagées (pas recopiées) :
   * on ne fait une copie qu'au moment où on va vraiment modifier une cel partagée (« copie à l'écriture »).
   * Avant, chaque ajout de frame recopiait TOUT le projet deux fois : avec beaucoup de grandes frames,
   * la mémoire explosait et l'appli plantait (écran noir).
   */
  getCel(l, f, create = true) {
    const k = this.key(l, f);
    let c = this.cels.get(k);
    if (c && c._shared) {
      c = this.copyCel(c);
      this.cels.set(k, c);
    } else if (!c && create) {
      c = this.newCel();
      this.cels.set(k, c);
    }
    return c;
  }
  copyCel(c) {
    if (isPacked(c)) return c; // compressée = immuable : on peut la partager
    if (this.mode === 'pixel') {
      const n = makeCanvas(c.width, c.height);
      ctx2d(n).drawImage(c, 0, 0);
      return n;
    }
    return { shapes: structuredClone(c.shapes) };
  }
  hasContent(l, f) {
    const k = this.key(l, f);
    if (this.mode === 'pixel') return !!this.flags.get(k);
    const c = this.cels.get(k);
    return !!(c && c.shapes.length);
  }
  updateFlag(l, f) {
    if (this.mode !== 'pixel') return;
    const k = this.key(l, f);
    const c = this.cels.raw(k);
    this.stamps.set(k, (this.stamps.get(k) || 0) + 1);
    if (!c) return this.flags.delete(k);
    if (isPacked(c)) return this.flags.set(k, !c.empty);
    const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
    let any = false;
    for (let i = 3; i < d.length; i += 4) if (d[i]) { any = true; break; }
    this.flags.set(k, any);
  }
  updateAllFlags() {
    for (const k of this.cels.keys()) {
      const [l, f] = k.split(':');
      this.updateFlag(l, f);
    }
  }
  getCelData(l, f) {
    const c = this.getCel(l, f);
    return this.mode === 'pixel' ? ctx2d(c).getImageData(0, 0, c.width, c.height) : structuredClone(c.shapes);
  }
  setCelData(l, f, data) {
    const c = this.getCel(l, f);
    if (this.mode === 'pixel') {
      ctx2d(c).putImageData(data, 0, 0);
      this.updateFlag(l, f);
    } else c.shapes = structuredClone(data);
  }
  removeCels({ layerId, frameId }) {
    for (const k of [...this.cels.keys()]) {
      const [l, f] = k.split(':');
      if (l === layerId || f === frameId) {
        this.cels.delete(k);
        this.flags.delete(k);
      }
    }
  }
  duration(i) {
    return this.frames[i]?.duration || 1000 / this.fps;
  }

  snapshot() {
    return {
      width: this.width,
      height: this.height,
      fps: this.fps,
      layers: structuredClone(this.layers),
      frames: structuredClone(this.frames),
      tags: structuredClone(this.tags || []),
      cels: new Map([...this.cels].map(([k, c]) => ((c._shared = true), [k, c]))),
      flags: new Map(this.flags),
    };
  }
  restore(s) {
    this.width = s.width;
    this.height = s.height;
    this.fps = s.fps;
    this.layers = structuredClone(s.layers);
    this.frames = structuredClone(s.frames);
    this.tags = structuredClone(s.tags || []);
    this.cels = new CelStore(s.cels); // partagées : copiées seulement si on les modifie (getCel)
    this.flags = new Map(s.flags);
    this.epoch = (this.epoch || 0) + 1; // les miniatures gardées ne valent plus rien
  }

  /** anchor : 'center', 'topleft', 'top', 'topright', 'left', 'right', 'bottomleft', 'bottom', 'bottomright', ou un décalage {x, y} */
  resize(w, h, anchor = 'center') {
    const side = (lo, hi, d) => (anchor.includes(lo) ? 0 : anchor.includes(hi) ? d : Math.round(d / 2));
    const free = typeof anchor === 'object';
    const ox = free ? anchor.x : side('left', 'right', w - this.width);
    const oy = free ? anchor.y : side('top', 'bottom', h - this.height);
    for (const [k, c] of this.cels) {
      if (this.mode === 'pixel') {
        const n = makeCanvas(w, h);
        ctx2d(n).drawImage(asCanvas(c), ox, oy);
        this.cels.set(k, n);
      } else {
        this.cels.set(k, { shapes: c.shapes.map((s) => ({ ...s, pts: s.pts.map(([x, y]) => [x + ox, y + oy]) })) });
      }
    }
    this.width = w;
    this.height = h;
    this.updateAllFlags();
  }

  /**
   * Comme serialize(), mais sans bloquer l'appli : les images sont encodées en arrière-plan (toBlob),
   * une à la fois, et celles qui n'ont pas changé depuis la dernière fois sont reprises du cache.
   */
  async serializeAsync(cache, onProgress) {
    const out = this.serialize(true);
    // on rend la main à l'interface toutes les ~12 ms de travail (pas après chaque image : trop lent)
    let last = performance.now();
    const tick = async () => {
      if (performance.now() - last < 12) return;
      await new Promise((r) => setTimeout(r));
      last = performance.now();
    };
    // plusieurs images encodées en parallèle (le navigateur les encode hors du fil principal)
    const todo = [];
    for (const [k, c] of this.cels) {
      if (this.mode !== 'pixel' || !this.flags.get(k)) continue;
      const stamp = this.stamps.get(k) || 0, hit = cache?.get(c);
      if (hit && hit.stamp === stamp) out.cels[k] = hit.url;
      else todo.push([k, c, stamp]);
    }
    let next = 0, done = 0;
    const worker = async () => {
      while (next < todo.length) {
        const [k, c, stamp] = todo[next++];
        // petite image : encodée tout de suite (rapide) ; grande : hors du fil principal (sinon l'appli se fige)
        const cv = asCanvas(c);
        const url = cv.width * cv.height <= 600000 ? cv.toDataURL('image/png') : await canvasToDataURL(cv);
        cache?.set(c, { stamp, url });
        out.cels[k] = url;
        if (++done % 25 === 0) onProgress?.(done / todo.length);
        await tick();
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    // l'ordre des cels dans le fichier reste celui du document
    const ordered = {};
    for (const k of this.cels.keys()) if (k in out.cels) ordered[k] = out.cels[k];
    out.cels = ordered;
    return out;
  }

  serialize(skipPixels = false) {
    const cels = {};
    for (const [k, c] of this.cels) {
      if (this.mode === 'pixel') {
        if (this.flags.get(k) && !skipPixels) cels[k] = asCanvas(c).toDataURL('image/png');
      } else if (c.shapes.length) cels[k] = c.shapes;
    }
    return {
      app: 'animotion',
      version: 1,
      mode: this.mode,
      width: this.width,
      height: this.height,
      fps: this.fps,
      layers: this.layers,
      frames: this.frames,
      ...(this.tags?.length ? { tags: this.tags.filter((t) => this.tagRange(t)) } : {}),
      cels,
    };
  }

  /**
   * Charge un projet .animo. Le chargement est tolérant pour qu'un humain ou une IA puisse écrire le fichier à la main :
   * - champs manquants = valeurs par défaut
   * - clés de cels "calque:frame" avec les ids OU les numéros (0, 1, 2…)
   * - pixel : image PNG (data URL) ou texte { rows: ["..##.."], palette: { "#": "#ff0000" } }
   * - dessin : formes { pts: [[x,y]…] } ou simples { type: "rect"|"ellipse"|"circle"|"line"|"path", … }
   */
  static async load(o) {
    if (!o || o.app !== 'animotion') throw new Error("Ce fichier n'est pas un projet Animotion (il manque \"app\": \"animotion\")");
    const mode = o.mode === 'vector' || o.mode === 'dessin' ? 'vector' : 'pixel';
    const num = (v, def, min, max) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.max(min, Math.min(max, Math.round(+v))) : def);
    const d = new Doc(mode, num(o.width, mode === 'pixel' ? 32 : 800, 1, 8192), num(o.height, mode === 'pixel' ? 32 : 600, 1, 8192), num(o.fps, 12, 1, 60));
    const layers = Array.isArray(o.layers) && o.layers.length ? o.layers : [{}];
    d.layers = layers.map((l, i) => ({
      id: String(l.id ?? 'calque' + (i + 1)).replace(/:/g, '_'),
      name: String(l.name ?? 'Calque ' + (i + 1)),
      visible: l.visible !== false,
      locked: !!l.locked,
      opacity: Math.max(0, Math.min(1, Number.isFinite(+l.opacity) && l.opacity !== null ? +l.opacity : 1)),
      ...(l.blend && l.blend !== 'normal' ? { blend: String(l.blend) } : {}),
      ...(l.ref ? { ref: true } : {}),
    }));
    const frames = Array.isArray(o.frames) && o.frames.length ? o.frames : typeof o.frames === 'number' ? Array.from({ length: o.frames }, () => ({})) : [{}];
    d.frames = frames.map((f, i) => ({
      id: String(f?.id ?? 'f' + (i + 1)).replace(/:/g, '_'),
      duration: Number.isFinite(+f?.duration) && f?.duration ? Math.max(10, Math.round(+f.duration)) : null,
    }));
    // tags d'animation : bornes en ids de frame ou en numéros (à partir de 0)
    const fid = (v) => (d.frames.find((f) => f.id === String(v)) || (Number.isInteger(+v) ? d.frames[+v] : null))?.id;
    d.tags = (Array.isArray(o.tags) ? o.tags : []).map((t, i) => ({
      id: String(t?.id ?? 'tag' + (i + 1)), name: String(t?.name ?? 'Tag ' + (i + 1)).slice(0, 40),
      color: /^#[0-9a-f]{6}$/i.test(t?.color) ? t.color : TAG_COLORS[i % TAG_COLORS.length],
      from: fid(t?.from), to: fid(t?.to ?? t?.from),
    })).filter((t) => t.from && t.to);
    // "calque:frame" -> clé interne (accepte les ids ou les numéros)
    const resolve = (key) => {
      const [lk, fk] = String(key).split(':');
      const l = d.layers.find((x) => x.id === lk) || (/^\d+$/.test(lk) ? d.layers[+lk] : null);
      const f = d.frames.find((x) => x.id === fk) || (/^\d+$/.test(fk) ? d.frames[+fk] : null);
      return l && f ? d.key(l.id, f.id) : null;
    };
    // pixel : chaque image est décodée dans un canvas de travail puis rangée compressée (voir CelStore)
    const work = mode === 'pixel' ? makeCanvas(d.width, d.height) : null, wctx = work && ctx2d(work);
    for (const k of Object.keys(o.cels || {})) {
      const v = o.cels[k];
      const key = resolve(k);
      if (!key || v == null) continue;
      if (mode === 'pixel') {
        wctx.clearRect(0, 0, d.width, d.height);
        if (typeof v === 'string') await drawDataURL(wctx, v);
        else drawRows(wctx, Array.isArray(v) ? { rows: v } : v, o.palette);
        const p = packCanvas(work);
        d.cels.set(key, p);
        d.flags.set(key, !p.empty);
      } else {
        const list = Array.isArray(v) ? v : Array.isArray(v.shapes) ? v.shapes : [];
        d.cels.set(key, { shapes: list.map(normalizeShape).filter(Boolean) });
      }
    }
    if (mode !== 'pixel') d.updateAllFlags();
    return d;
  }
}

/**
 * Dessine une image (data URL) puis la libère tout de suite. Avec une balise <img>, le navigateur garde
 * chaque image décodée en cache : à l'ouverture d'un gros projet, ça faisait des centaines de Mo en plus.
 */
async function drawDataURL(ctx, url) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(await (await fetch(url)).blob());
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return;
    } catch {}
  }
  ctx.drawImage(await loadImage(url), 0, 0);
}

/** PNG en data URL, encodé hors du fil principal quand c'est possible */
function canvasToDataURL(c) {
  return new Promise((resolve) => {
    if (!c.toBlob) return resolve(c.toDataURL('image/png'));
    c.toBlob((blob) => {
      if (!blob) return resolve(c.toDataURL('image/png'));
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => resolve(c.toDataURL('image/png'));
      r.readAsDataURL(blob);
    }, 'image/png');
  });
}

// ---------------------------------------------------------- Aides au chargement « écrit à la main »
const CLEAR = new Set(['.', ' ', '_', '-', '0']);
export function drawRows(ctx, cel, globalPal) {
  const pal = { ...(globalPal || {}), ...(cel.palette || {}) };
  const ox = Math.round(+cel.x || 0), oy = Math.round(+cel.y || 0);
  (cel.rows || []).forEach((row, y) => {
    const cells = typeof row === 'string' ? [...row] : Array.isArray(row) ? row : [];
    cells.forEach((ch, x) => {
      const key = String(ch);
      let col = Object.prototype.hasOwnProperty.call(pal, key) ? pal[key] : CLEAR.has(key) ? null : '#ff00ff'; // magenta = caractère sans couleur
      if (!col) return;
      if (col === 'transparent') return ctx.clearRect(ox + x, oy + y, 1, 1);
      ctx.fillStyle = col;
      ctx.fillRect(ox + x, oy + y, 1, 1);
    });
  });
}

function ellipsePts(cx, cy, rx, ry) {
  const pts = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
}

export function normalizeShape(s) {
  if (!s || typeof s !== 'object') return null;
  const n = (v, def = 0) => (Number.isFinite(+v) ? +v : def);
  let pts = Array.isArray(s.pts) ? s.pts : Array.isArray(s.points) ? s.points : null;
  let closed = !!s.closed, smooth = !!s.smooth;
  switch (s.type) {
    case 'rect': {
      const x = n(s.x), y = n(s.y), w = n(s.w ?? s.width, 10), h = n(s.h ?? s.height, 10);
      pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
      closed = true; smooth = false;
      break;
    }
    case 'circle':
    case 'ellipse':
      pts = ellipsePts(n(s.cx), n(s.cy), n(s.rx ?? s.r, 10), n(s.ry ?? s.r, 10));
      closed = true; smooth = true;
      break;
    case 'line':
      pts = [[n(s.x1), n(s.y1)], [n(s.x2), n(s.y2)]];
      closed = false; smooth = false;
      break;
    case 'polygon':
      closed = true;
      break;
    case 'path':
    default:
      if (s.smooth === undefined && pts && pts.length > 2) smooth = true;
  }
  if (!pts || !pts.length) return null;
  const r2 = (v) => Math.round(v * 100) / 100;
  pts = pts.map((p) => (Array.isArray(p) ? [r2(n(p[0])), r2(n(p[1]))] : [r2(n(p.x)), r2(n(p.y))]));
  // image importée : ses 4 coins et sa taille d'origine (avant, elle redevenait un simple rectangle à la réouverture)
  if (typeof s.img === 'string' && s.img && pts.length === 4) {
    return { id: s.id ? String(s.id) : newId(), img: s.img, iw: Math.max(1, n(s.iw, 1)), ih: Math.max(1, n(s.ih, 1)), pts };
  }
  const filled = s.fill && s.fill !== 'none' && s.fill !== 'transparent' ? s.fill : null;
  const out = {
    id: s.id ? String(s.id) : newId(),
    pts, smooth, closed,
    stroke: s.stroke === null || s.stroke === 'none' ? null : s.stroke || (filled ? null : '#000000'),
    // épaisseur du trait : strokeWidth (pour rect, « width » désigne la largeur du rectangle)
    width: n(s.strokeWidth ?? (s.type === 'rect' ? undefined : s.width), 3),
    fill: filled,
  };
  // style du pinceau (néon, calligraphie…) et pression du stylet point par point : gardés eux aussi
  if (typeof s.brush === 'string' && s.brush && s.brush !== 'round') out.brush = s.brush;
  if (Array.isArray(s.pw) && s.pw.length === pts.length) out.pw = s.pw.map((v) => Math.max(0, Math.min(1, r2(n(v, 1)))));
  return out;
}
