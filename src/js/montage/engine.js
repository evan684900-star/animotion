// Mode Montage : composition d'une image du montage au temps t
import { M, clipsOn, clipEnd, mediaById, trackById, keyAt } from './model.js';
import { animFrame, gifFrame } from './media.js';
import { sourceCamera, libereCamera } from './camera.js';
import { makeCanvas } from '../util.js';
import { gradeActive, applyGrade, GRADE } from './grade.js';
import { TRANSITION_LIST, TRANSITION_BY_ID, EFFECT_LIST, applyFx, applyTransition, layer } from './fx.js';

export const hooks = { redraw: () => {}, onElement: () => {} };

// ---------------------------------------------------------- éléments <video>/<audio> (un par clip)
const elements = new Map();
export function elementFor(c) {
  const rt = M.media.get(c.media);
  if (!rt?.url) return null;
  let el = elements.get(c.id);
  if (!el || el.dataset.src !== rt.url) {
    el?.pause();
    el = document.createElement(c.type === 'audio' ? 'audio' : 'video');
    el.preload = 'auto';
    // fichiers servis par le serveur local de l'appli : images et son restent utilisables (export, incrustation)
    if (/^http:\/\/127\.0\.0\.1:/.test(rt.url)) el.crossOrigin = 'anonymous';
    el.playsInline = true;
    el.src = rt.url;
    el.dataset.src = rt.url;
    el.preservesPitch = true;
    el.addEventListener('seeked', () => hooks.redraw());
    el.addEventListener('loadeddata', () => hooks.redraw());
    elements.set(c.id, el);
    hooks.onElement(el);
  }
  return el;
}
export const allElements = () => elements;
export function pruneElements() {
  const ids = new Set(M.project?.clips.map((c) => c.id) || []);
  for (const [id, el] of elements) if (!ids.has(id)) { el.pause(); elements.delete(id); }
}
export function disposeAll() {
  for (const el of elements.values()) { el.pause(); el.removeAttribute('src'); el.load(); }
  elements.clear();
  libereCamera();
}

// ---------------------------------------------------------- filtres prédéfinis
export const FILTERS = {
  none: { label: 'Original' },
  vif: { label: 'Vif', saturate: 150, contrast: 115 },
  doux: { label: 'Doux', contrast: 90, brightness: 106, saturate: 90 },
  vintage: { label: 'Vintage', sepia: 45, contrast: 108, saturate: 85, brightness: 104 },
  nb: { label: 'Noir & blanc', grayscale: 100, contrast: 110 },
  sepia: { label: 'Sépia', sepia: 90 },
  chaud: { label: 'Chaud', saturate: 115, tint: ['#ff8a2a', 0.14] },
  froid: { label: 'Froid', saturate: 95, tint: ['#2a7fff', 0.16] },
  cine: { label: 'Ciné', contrast: 122, saturate: 85, tint: ['#0f6a6a', 0.1] },
  retro: { label: 'Rétro', sepia: 35, hue: -12, contrast: 92 },
  neon: { label: 'Néon', saturate: 210, contrast: 125, hue: 14 },
  pastel: { label: 'Pastel', saturate: 60, brightness: 112, contrast: 90 },
  nuit: { label: 'Nuit', brightness: 72, saturate: 70, tint: ['#1d3b8f', 0.22] },
  drama: { label: 'Dramatique', contrast: 150, brightness: 90, saturate: 70 },
  reve: { label: 'Rêve', brightness: 110, saturate: 120, blur: 1, tint: ['#ff7ad9', 0.08] },
  delave: { label: 'Délavé', contrast: 80, brightness: 110, saturate: 70 },
  // préréglages qui utilisent aussi l'étalonnage avancé (champ grade, dosé par l'intensité du filtre)
  portrait: { label: 'Portrait doux', cat: 'Portrait', brightness: 104, contrast: 94, saturate: 104, grade: { clarity: -30, highlights: 10, temperature: 6 } },
  teint: { label: 'Teint naturel', cat: 'Portrait', grade: { vibrance: 15, temperature: 6, shadows: 12 } },
  eclat: { label: 'Éclaircissement doux', cat: 'Portrait', brightness: 106, grade: { shadows: 28, highlights: -12, clarity: -10 } },
  tealorange: { label: 'Teal & orange', cat: 'Cinéma', contrast: 110, grade: { vibrance: 20, wheels: { lift: { x: -0.531, y: -0.142, l: 0 }, gain: { x: 0.390, y: 0.225, l: 0 } } } },
  'cine-froid': { label: 'Tons froids', cat: 'Cinéma', contrast: 108, grade: { temperature: -38, tint: 6, shadows: -8 } },
  'cine-chaud': { label: 'Tons chauds', cat: 'Cinéma', contrast: 106, grade: { temperature: 38, vibrance: 10 } },
  kodak: { label: 'Kodak', cat: 'Cinéma', contrast: 112, saturate: 112, grade: { temperature: 16, blacks: -10, highlights: -12, vibrance: 15 } },
  fuji: { label: 'Fuji', cat: 'Cinéma', contrast: 105, grade: { temperature: -8, tint: -10, hsl: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [-8, -12, 0], [0, 0, 0], [0, 10, 0], [0, 0, 0], [0, 0, 0]] } },
  'nb-contraste': { label: 'N&B contrasté', cat: 'Noir et blanc', grayscale: 100, contrast: 145 },
  'nb-argentique': { label: 'N&B argentique', cat: 'Noir et blanc', grayscale: 100, contrast: 115, grade: { grain: 35, vignette: 30 } },
  'nb-estompe': { label: 'N&B estompé', cat: 'Noir et blanc', grayscale: 100, contrast: 82, brightness: 108, grade: { blacks: 30 } },
  nourriture: { label: 'Nourriture', cat: 'Thèmes', saturate: 118, grade: { temperature: 14, vibrance: 25, clarity: 15 } },
  paysage: { label: 'Paysage', cat: 'Thèmes', saturate: 112, grade: { vibrance: 30, clarity: 25, hsl: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 18, 0], [0, 0, 0], [0, 25, -10], [0, 0, 0], [0, 0, 0]] } },
  'nuit-ville': { label: 'Nuit en ville', cat: 'Thèmes', contrast: 110, grade: { temperature: -28, shadows: -10, highlights: 12, vibrance: 25 } },
  'retro-70': { label: 'Années 70', cat: 'Thèmes', sepia: 22, grade: { blacks: 22, grain: 25, temperature: 18, wheels: { lift: { x: 0.287, y: 0.201, l: 0 } } } },
};
/** Étalonnage du clip + celui de son filtre (dosé par l'intensité) */
export function effectiveGrade(c) {
  const f = FILTERS[c.filter?.name];
  if (!f?.grade) return c.grade;
  const k = (c.filter?.amount ?? 100) / 100, g = c.grade ? structuredClone(c.grade) : GRADE();
  for (const [key, v] of Object.entries(f.grade)) {
    if (typeof v === 'number') g[key] = (g[key] || 0) + v * k;
    else if (key === 'hsl') v.forEach((t, i) => t.forEach((x, j) => (g.hsl[i][j] += x * k)));
    else if (key === 'wheels') for (const [w, o] of Object.entries(v)) { g.wheels[w].x += o.x * k; g.wheels[w].y += o.y * k; g.wheels[w].l += (o.l || 0) * k; }
  }
  return g;
}
const NEUTRAL = { brightness: 100, contrast: 100, saturate: 100, hue: 0, blur: 0, grayscale: 0, sepia: 0, invert: 0 };

function filterOf(c, extraBlur, sx) {
  const f = FILTERS[c.filter?.name] || FILTERS.none;
  const k = (c.filter?.amount ?? 100) / 100;
  const v = {};
  for (const key of Object.keys(NEUTRAL)) {
    const preset = f[key] === undefined ? NEUTRAL[key] : NEUTRAL[key] + (f[key] - NEUTRAL[key]) * k;
    const a = c.adjust?.[key] ?? NEUTRAL[key];
    v[key] = key === 'hue' || key === 'blur' || key === 'grayscale' || key === 'sepia' || key === 'invert' ? preset + a - NEUTRAL[key] : (preset * a) / 100;
  }
  const parts = [];
  if (v.brightness !== 100) parts.push(`brightness(${v.brightness}%)`);
  if (v.contrast !== 100) parts.push(`contrast(${v.contrast}%)`);
  if (v.saturate !== 100) parts.push(`saturate(${v.saturate}%)`);
  if (v.hue) parts.push(`hue-rotate(${v.hue}deg)`);
  if (v.grayscale) parts.push(`grayscale(${Math.min(100, v.grayscale)}%)`);
  if (v.sepia) parts.push(`sepia(${Math.min(100, v.sepia)}%)`);
  if (v.invert) parts.push(`invert(${Math.min(100, v.invert)}%)`);
  const blur = (v.blur + extraBlur) * sx;
  if (blur > 0.05) parts.push(`blur(${blur}px)`);
  return { css: parts.join(' ') || 'none', tint: f.tint ? [f.tint[0], f.tint[1] * k] : null };
}

// ---------------------------------------------------------- textes, formes
const textCache = new Map();
/** Texte vivant (chrono, compte à rebours, nombre qui monte) : « # » dans le texte est remplacé par la valeur ; null = texte normal */
export function counterText(c, local) {
  const k = c.text?.counter;
  if (!k?.mode) return null;
  const at = Number.isFinite(local) ? Math.max(0, Math.min(c.duration, local)) : c.duration;
  const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  let v;
  if (k.mode === 'up') v = clock(Math.floor(at + 1e-6));
  else if (k.mode === 'down') v = clock(Math.ceil(c.duration - at - 1e-6));
  else {
    // le nombre arrive un peu avant la fin du clip, en ralentissant
    const p = 1 - (1 - Math.min(1, at / Math.max(0.05, c.duration * 0.8))) ** 3;
    v = Math.round((k.from || 0) + ((k.to ?? 100) - (k.from || 0)) * p).toLocaleString('fr-FR').replace(/\s/g, ' ');
  }
  const t = String(c.text.content ?? '');
  return t.includes('#') ? t.replace('#', v) : v;
}
export function renderText(c, local = Infinity) {
  const T = c.text;
  const full = counterText(c, local) ?? String(T.content ?? '');
  // machine à écrire : ~14 lettres par seconde, sans dépasser 70 % de la durée du clip
  const progress = local / Math.max(0.3, Math.min(c.duration * 0.7, full.length * 0.07));
  const shown = T.typewriter ? full.slice(0, Math.round(full.length * Math.min(1, progress))) : full;
  // mot par mot (comme les sous-titres de CapCut) : chaque mot a son moment, réparti selon sa longueur sur 90 % du clip
  const wordMode = T.words && T.words !== 'none' ? T.words : null;
  let wordAt = -1;
  if (wordMode) {
    const ws = full.split(/\s+/).filter(Boolean), total = ws.reduce((s, w) => s + w.length + 1, 0) || 1, span = Math.max(0.2, c.duration * 0.9);
    let acc = 0;
    wordAt = -1;
    for (let i = 0; i < ws.length; i++) { if (local >= (acc / total) * span) wordAt = i; acc += ws[i].length + 1; }
    if (local === Infinity) wordAt = ws.length - 1;
  }
  const key = JSON.stringify(T) + '|' + (T.counter ? full : '') + '|' + shown.length + '|' + wordAt;
  if (textCache.has(key)) return textCache.get(key);
  const font = `${T.italic ? 'italic ' : ''}${T.bold ? 800 : 400} ${T.size}px "${T.font}", "Segoe UI", sans-serif`;
  const m = makeCanvas(4, 4).getContext('2d');
  m.font = font;
  if ('letterSpacing' in m) m.letterSpacing = `${T.spacing || 0}px`;
  const lines = full.split('\n');
  const lh = T.size * 1.18;
  const widths = lines.map((l) => m.measureText(l || ' ').width);
  const ow = T.outline ? T.outlineWidth : 0;
  const pad = (T.bg ? T.size * 0.35 : 0) + ow + (T.glow ? T.size * 0.4 : T.shadow ? T.size * 0.12 : 4);
  const w = Math.ceil(Math.max(...widths) + pad * 2), h = Math.ceil(lines.length * lh + pad * 2);
  const cv = makeCanvas(Math.min(w, 8000), Math.min(h, 8000));
  // image en mémoire ordinaire (pas dans la carte graphique) : des centaines de textes / sous-titres ne la saturent plus
  const x = cv.getContext('2d', { willReadFrequently: true });
  x.font = font;
  if ('letterSpacing' in x) x.letterSpacing = `${T.spacing || 0}px`;
  x.textBaseline = 'middle';
  x.textAlign = T.align;
  if (T.bg) {
    x.globalAlpha = T.bgOpacity ?? 0.6;
    x.fillStyle = T.bgColor;
    x.beginPath();
    x.roundRect(ow / 2, ow / 2, w - ow, h - ow, T.size * 0.25);
    x.fill();
    x.globalAlpha = 1;
  }
  const ax = T.align === 'left' ? pad : T.align === 'right' ? w - pad : w / 2;
  const shownLines = shown.split('\n');
  const paint = (str, px, py, fill) => {
    if (T.outline && ow > 0) {
      x.lineJoin = 'round';
      x.lineWidth = ow * 2;
      x.strokeStyle = T.outlineColor;
      x.strokeText(str, px, py);
    }
    if (T.glow) { x.shadowColor = fill; x.shadowBlur = T.size * 0.35; }
    else if (T.shadow) { x.shadowColor = (T.shadowColor || '#000000') + 'aa'; x.shadowBlur = T.size * 0.08; x.shadowOffsetY = T.size * 0.05; }
    x.fillStyle = fill;
    x.fillText(str, px, py);
    if (T.glow) x.fillText(str, px, py);
    x.shadowColor = 'transparent';
    x.shadowOffsetY = 0;
  };
  if (wordMode) {
    // chaque mot est dessiné à sa place : invisible avant son tour (« mot par mot ») ou surligné quand c'est le sien (« karaoké »)
    x.textAlign = 'left';
    const space = x.measureText(' ').width;
    let k = 0;
    lines.forEach((line, i) => {
      const y = pad + lh * i + lh / 2;
      let px = T.align === 'left' ? pad : T.align === 'right' ? w - pad - widths[i] : (w - widths[i]) / 2;
      for (const word of line.split(/\s+/).filter(Boolean)) {
        const ww = x.measureText(word).width;
        const now = k === wordAt;
        if (wordMode === 'karaoke') paint(word, px, y, now ? T.hlColor || '#ffec27' : T.color);
        else if (k <= wordAt) paint(word, px, y, now && wordMode === 'pop' ? T.hlColor || '#ffec27' : T.color);
        px += ww + space;
        k++;
      }
    });
    keepText(key, cv);
    return cv;
  }
  shownLines.forEach((line, i) => {
    const y = pad + lh * i + lh / 2;
    if (T.outline && ow > 0) {
      x.lineJoin = 'round';
      x.lineWidth = ow * 2;
      x.strokeStyle = T.outlineColor;
      x.strokeText(line, ax, y);
    }
    if (T.glow) { x.shadowColor = T.color; x.shadowBlur = T.size * 0.35; }
    else if (T.shadow) { x.shadowColor = (T.shadowColor || '#000000') + 'aa'; x.shadowBlur = T.size * 0.08; x.shadowOffsetY = T.size * 0.05; }
    x.fillStyle = T.color;
    x.fillText(line, ax, y);
    if (T.glow) x.fillText(line, ax, y);
    x.shadowColor = 'transparent';
  });
  keepText(key, cv);
  return cv;
}
// les textes déjà dessinés sont gardés dans la limite d'un budget de mémoire (les plus anciens partent d'abord)
let textBytes = 0;
const TEXT_BUDGET = 64 * 1024 * 1024;
function keepText(key, cv) {
  textCache.set(key, cv);
  textBytes += cv.width * cv.height * 4;
  for (const [k, v] of textCache) {
    if (textBytes <= TEXT_BUDGET || textCache.size <= 4) break;
    textCache.delete(k);
    textBytes -= v.width * v.height * 4;
  }
}
/** Le processus graphique a redémarré : les images gardées sont oubliées et seront redessinées */
export function clearRenderCaches() {
  textCache.clear();
  textBytes = 0;
  shapeCache.clear();
}

const shapeCache = new Map();
export function renderShape(c) {
  const s = c.shape || { kind: 'rect', w: 400, h: 400 };
  const key = JSON.stringify(s) + c.color;
  if (shapeCache.has(key)) return shapeCache.get(key);
  const w = Math.max(2, Math.round(s.w)), h = Math.max(2, Math.round(s.h));
  const cv = makeCanvas(w, h);
  const x = cv.getContext('2d');
  x.fillStyle = c.color || '#2f8cff';
  x.beginPath();
  const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2;
  switch (s.kind) {
    case 'circle': x.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'round': x.roundRect(0, 0, w, h, Math.min(w, h) * 0.18); break;
    case 'triangle': x.moveTo(cx, 0); x.lineTo(w, h); x.lineTo(0, h); x.closePath(); break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r;
        x[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
      x.closePath();
      break;
    case 'heart':
      x.moveTo(cx, h * 0.95);
      x.bezierCurveTo(-w * 0.1, h * 0.55, w * 0.1, -h * 0.1, cx, h * 0.28);
      x.bezierCurveTo(w * 0.9, -h * 0.1, w * 1.1, h * 0.55, cx, h * 0.95);
      break;
    case 'arrow':
      x.moveTo(0, h * 0.35); x.lineTo(w * 0.6, h * 0.35); x.lineTo(w * 0.6, 0); x.lineTo(w, cy);
      x.lineTo(w * 0.6, h); x.lineTo(w * 0.6, h * 0.65); x.lineTo(0, h * 0.65); x.closePath();
      break;
    case 'ring': x.lineWidth = r * 0.16; x.strokeStyle = c.color || '#2f8cff'; x.ellipse(cx, cy, w / 2 - x.lineWidth / 2, h / 2 - x.lineWidth / 2, 0, 0, Math.PI * 2); x.stroke(); shapeCache.set(key, cv); return cv;
    case 'check': x.lineWidth = r * 0.24; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = c.color || '#2fd47a'; x.moveTo(w * 0.15, h * 0.55); x.lineTo(w * 0.42, h * 0.8); x.lineTo(w * 0.86, h * 0.22); x.stroke(); shapeCache.set(key, cv); return cv;
    case 'cross': x.lineWidth = r * 0.24; x.lineCap = 'round'; x.strokeStyle = c.color || '#ff004d'; x.moveTo(w * 0.2, h * 0.2); x.lineTo(w * 0.8, h * 0.8); x.moveTo(w * 0.8, h * 0.2); x.lineTo(w * 0.2, h * 0.8); x.stroke(); shapeCache.set(key, cv); return cv;
    case 'burst':
      for (let i = 0; i < 32; i++) { const a = (i * Math.PI) / 16, rr = i % 2 ? r * 0.78 : r; x[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); }
      x.closePath();
      break;
    case 'bubble':
      x.roundRect(0, 0, w, h * 0.78, Math.min(w, h) * 0.18);
      x.moveTo(w * 0.22, h * 0.7); x.lineTo(w * 0.14, h); x.lineTo(w * 0.42, h * 0.74);
      break;
    case 'curve-arrow': {
      x.lineWidth = r * 0.14; x.lineCap = 'round'; x.strokeStyle = c.color || '#ffec27';
      x.moveTo(w * 0.12, h * 0.85); x.quadraticCurveTo(w * 0.15, h * 0.2, w * 0.78, h * 0.25); x.stroke();
      x.beginPath(); x.fillStyle = c.color || '#ffec27'; x.moveTo(w * 0.95, h * 0.25); x.lineTo(w * 0.7, h * 0.05); x.lineTo(w * 0.72, h * 0.45); x.closePath(); x.fill();
      shapeCache.set(key, cv); return cv;
    }
    default: x.rect(0, 0, w, h);
  }
  x.fill();
  shapeCache.set(key, cv);
  return cv;
}

// ---------------------------------------------------------- source d'un clip
let colorCv = null;
/** Ce qu'il faut dessiner pour un clip : { src, w, h, project } (project = tailles exprimées en pixels du projet) */
/** Pendant l'export rapide : images vidéo décodées à l'avance (clip -> canvas), à la place des éléments <video> */
export const frameSource = { get: null };

function sourceOf(c, local, W, H) {
  // GIF et animations à l'envers : on lit depuis la fin (une vidéo à l'envers est, elle, un vrai nouveau fichier)
  const mt = c.reverse && (c.type === 'gif' || c.type === 'anim') ? c.in + Math.max(0, c.duration - local - 1e-3) * c.speed : c.in + local * c.speed;
  const m = c.media && mediaById(c.media);
  const rt = c.media && M.media.get(c.media);
  switch (c.type) {
    case 'video': {
      const f = frameSource.get?.(c);
      if (f) return { src: f, w: f.width, h: f.height };
      if (f === null) return null;
      const el = elementFor(c);
      if (!el || el.readyState < 2 || !el.videoWidth) return null;
      return { src: el, w: el.videoWidth, h: el.videoHeight };
    }
    case 'image':
      // effet « Caméra » : dessiné à la taille du projet, puis placé comme une image normale (net dès qu'on agrandit)
      if (c.camera && rt?.img) return { src: sourceCamera(c, rt.img, mt), w: M.project.width, h: M.project.height, pixel: W * (c.transform?.scale ?? 1) >= M.project.width };
      return rt?.img ? { src: rt.img, w: m.width, h: m.height } : null;
    case 'gif': {
      const f = gifFrame(rt, mt, c.loop);
      return f ? { src: f, w: f.width, h: f.height } : null;
    }
    case 'anim': {
      const f = animFrame(m, rt, mt, W, H, c.loop);
      return f ? { src: f, w: f.width, h: f.height, pixel: m?.pixel } : null;
    }
    case 'color':
      if (!colorCv) colorCv = makeCanvas(2, 2);
      { const x = colorCv.getContext('2d'); x.fillStyle = c.color || '#000'; x.fillRect(0, 0, 2, 2); }
      return { src: colorCv, w: 2, h: 2, fill: true };
    case 'shape': {
      const cv = renderShape(c);
      return { src: cv, w: cv.width, h: cv.height, project: true };
    }
    case 'text': {
      const cv = renderText(c, local);
      return { src: cv, w: cv.width, h: cv.height, project: true };
    }
  }
  return null;
}

// ---------------------------------------------------------- animations d'entrée / sortie et mouvement
const easeOut = (t) => 1 - (1 - t) ** 3;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const backOut = (t) => { const k = 1.70158; return 1 + (k + 1) * (t - 1) ** 3 + k * (t - 1) ** 2; };
export const ANIMS = {
  none: 'Aucune', fade: 'Fondu', 'slide-left': 'Glisser ←', 'slide-right': 'Glisser →', 'slide-up': 'Glisser ↑', 'slide-down': 'Glisser ↓',
  'zoom-in': 'Zoom avant', 'zoom-out': 'Zoom arrière', pop: 'Rebond', spin: 'Rotation', blur: 'Flou', bounce: 'Chute rebondie',
  elastique: 'Élastique', glitch: 'Glitch', vague: 'Vague', tombe: 'Tombe du ciel', flip: 'Retournement',
};
/** Animations en boucle, pendant toute la durée du clip */
export const LOOPS = {
  none: 'Aucune', pulse: 'Pulsation', battement: 'Battement de cœur', flotte: 'Flotter', balance: 'Balancer', rebond: 'Rebondir',
  tremble: 'Trembler', tourne: 'Tourner', clignote: 'Clignoter', glitch: 'Glitch', vague: 'Vague', zoomlent: 'Zoom lent', respire: 'Respirer',
};
function applyLoop(type, t, speed, tf) {
  const s = speed || 1, x = t * s;
  switch (type) {
    case 'pulse': tf.scale *= 1 + 0.07 * Math.sin(x * Math.PI * 2); break;
    case 'battement': { const p = x % 1, g = (m) => Math.exp(-(((p - m) / 0.06) ** 2)); tf.scale *= 1 + 0.12 * Math.max(g(0.15), 0.7 * g(0.35)); break; }
    case 'flotte': tf.y += Math.sin(x * Math.PI) * 0.015; break;
    case 'balance': tf.rotation += Math.sin(x * Math.PI * 1.4) * 8; break;
    case 'rebond': tf.y -= Math.abs(Math.sin(x * Math.PI * 1.6)) * 0.04; break;
    case 'tremble': { const f = Math.floor(x * 24); tf.x += (hashA(f) - 0.5) * 0.008; tf.y += (hashA(f + 7) - 0.5) * 0.008; break; }
    case 'tourne': tf.rotation += x * 90; break;
    case 'clignote': tf.opacity *= Math.sin(x * Math.PI * 3) > -0.2 ? 1 : 0.15; break;
    case 'glitch': { const f = Math.floor(x * 12); if (hashA(f) > 0.7) { tf.x += (hashA(f + 3) - 0.5) * 0.04; tf.opacity *= 0.7; } break; }
    case 'vague': tf.rotation += Math.sin(x * Math.PI * 2) * 4; tf.y += Math.sin(x * Math.PI * 2 + 1) * 0.01; tf.scale *= 1 + Math.sin(x * Math.PI * 2 + 2) * 0.02; break;
    case 'zoomlent': tf.scale *= 1 + Math.min(1, x / 8) * 0.25; break;
    case 'respire': tf.scale *= 1 + 0.03 * Math.sin(x * Math.PI); tf.opacity *= 0.85 + 0.15 * Math.sin(x * Math.PI); break;
  }
}
const hashA = (n) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
function applyAnim(type, a, tf, out) {
  // a : 0 = invisible (début de l'entrée / fin de la sortie), 1 = normal
  if (type === 'none' || a >= 1) return;
  const e = easeOut(a);
  switch (type) {
    case 'fade': tf.opacity *= e; break;
    case 'slide-left': tf.x += (1 - e) * 0.6; tf.opacity *= Math.min(1, a * 3); break;
    case 'slide-right': tf.x -= (1 - e) * 0.6; tf.opacity *= Math.min(1, a * 3); break;
    case 'slide-up': tf.y += (1 - e) * 0.6; tf.opacity *= Math.min(1, a * 3); break;
    case 'slide-down': tf.y -= (1 - e) * 0.6; tf.opacity *= Math.min(1, a * 3); break;
    case 'zoom-in': tf.scale *= 0.3 + 0.7 * e; tf.opacity *= e; break;
    case 'zoom-out': tf.scale *= 1.8 - 0.8 * e; tf.opacity *= e; break;
    case 'pop': tf.scale *= Math.max(0, backOut(a)); break;
    case 'spin': tf.rotation += (1 - e) * (out ? 180 : -180); tf.scale *= 0.4 + 0.6 * e; tf.opacity *= e; break;
    case 'blur': tf.blur += (1 - e) * 24; tf.opacity *= e; break;
    case 'elastique': { const el2 = a >= 1 ? 1 : 2 ** (-10 * a) * Math.sin((a * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1; tf.scale *= Math.max(0, el2); break; }
    case 'glitch': { const f = Math.floor(a * 20); tf.x += (1 - a) * (hashA(f) - 0.5) * 0.08; tf.opacity *= a < 0.95 && hashA(f + 9) > 0.6 ? 0.2 : 1; break; }
    case 'vague': tf.rotation += (1 - e) * Math.sin(a * 12) * 15; tf.opacity *= e; tf.y += (1 - e) * 0.05; break;
    case 'tombe': tf.y -= (1 - e) * 0.8; tf.rotation += (1 - e) * (out ? -25 : 25); break;
    case 'flip': tf.scale *= Math.max(0.01, Math.abs(Math.cos((1 - e) * Math.PI / 2))); tf.opacity *= Math.min(1, a * 2); break;
    case 'bounce': {
      const b = a < 0.55 ? (a / 0.55) ** 2 : a < 0.8 ? 1 - 0.18 * Math.sin(((a - 0.55) / 0.25) * Math.PI) : 1 - 0.06 * Math.sin(((a - 0.8) / 0.2) * Math.PI);
      tf.y -= (1 - b) * (out ? -0.7 : 0.7);
      break;
    }
  }
}

function transformAt(c, local) {
  const tf = { ...c.transform, blur: 0 };
  const kv = keyAt(c, local);
  if (kv) for (const k of ['x', 'y', 'scale', 'rotation', 'opacity']) if (kv[k] !== undefined) tf[k] = kv[k];
  if (c.motion?.enabled && !kv) {
    const p = Math.max(0, Math.min(1, local / c.duration));
    const e = c.motion.ease === 'linear' ? p : easeInOut(p);
    for (const k of ['x', 'y', 'scale', 'rotation', 'opacity']) tf[k] = c.transform[k] + (c.motion.to[k] - c.transform[k]) * e;
  }
  if (c.animIn?.type !== 'none' && c.animIn.duration > 0) applyAnim(c.animIn.type, Math.min(1, local / c.animIn.duration), tf, false);
  if (c.animOut?.type !== 'none' && c.animOut.duration > 0) applyAnim(c.animOut.type, Math.min(1, (c.duration - local) / c.animOut.duration), tf, true);
  if (c.animLoop?.type && c.animLoop.type !== 'none') applyLoop(c.animLoop.type, local, c.animLoop.speed, tf);
  return tf;
}

// ---------------------------------------------------------- incrustation (fond vert)
const keyCv = makeCanvas(2, 2);
function chromaKey(src, sx, sy, sw, sh, dw, dh, ch) {
  const k = Math.min(1, 960 / Math.max(dw, dh, 1));
  const w = Math.max(1, Math.round(dw * k)), h = Math.max(1, Math.round(dh * k));
  keyCv.width = w;
  keyCv.height = h;
  const x = keyCv.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  const img = x.getImageData(0, 0, w, h), d = img.data;
  const n = parseInt(ch.color.slice(1), 16);
  const kr = (n >> 16) & 255, kg = (n >> 8) & 255, kb = n & 255;
  // comparaison en chrominance (Cb, Cr) : insensible à la luminosité
  const kcb = -0.169 * kr - 0.331 * kg + 0.5 * kb, kcr = 0.5 * kr - 0.419 * kg - 0.081 * kb;
  const tol = (ch.tolerance / 100) * 120, soft = Math.max(1, (ch.softness / 100) * 120);
  for (let i = 0; i < d.length; i += 4) {
    const cb = -0.169 * d[i] - 0.331 * d[i + 1] + 0.5 * d[i + 2], cr = 0.5 * d[i] - 0.419 * d[i + 1] - 0.081 * d[i + 2];
    const dist = Math.hypot(cb - kcb, cr - kcr);
    if (dist < tol) d[i + 3] = 0;
    else if (dist < tol + soft) {
      d[i + 3] *= (dist - tol) / soft;
      // retire le reflet vert sur les bords
      if (kg > kr && kg > kb) d[i + 1] = Math.min(d[i + 1], (d[i] + d[i + 2]) / 2 + 10);
    }
  }
  x.putImageData(img, 0, 0);
  return keyCv;
}

// ---------------------------------------------------------- dessin d'un clip
// Masque (une forme découpe le clip) et habillage (coins arrondis, bordure, ombre)
export const MASKS = { none: 'Aucun', circle: 'Cercle', rect: 'Rectangle', heart: 'Cœur', star: 'Étoile', linear: 'Moitié (ligne)', mirror: 'Bande' };
export const MASK = () => ({ type: 'none', x: 0.5, y: 0.5, w: 0.6, h: 0.6, rotation: 0, feather: 0, radius: 0, invert: false });
export const STYLE = () => ({ radius: 0, border: 0, borderColor: '#ffffff', shadow: 0, shadowColor: '#000000' });
const hasMask = (c) => !!c.mask && c.mask.type !== 'none';
const hasStyle = (c) => !!c.style && (c.style.radius > 0 || c.style.border > 0 || c.style.shadow > 0);
const decoCv = makeCanvas(2, 2), decoMask = makeCanvas(2, 2);
function outline(c, w, h) {
  const p = new Path2D(), m = c.mask;
  if (!hasMask(c)) {
    p.roundRect(0, 0, w, h, ((c.style?.radius || 0) / 100) * (Math.min(w, h) / 2));
    return p;
  }
  const q = new Path2D(), mw = Math.max(1, m.w * w), mh = Math.max(1, m.h * h), big = (w + h) * 2;
  switch (m.type) {
    case 'circle': { const r = Math.min(w, h) / 2; q.ellipse(0, 0, Math.max(1, m.w * r), Math.max(1, m.h * r), 0, 0, Math.PI * 2); break; }
    case 'heart':
      q.moveTo(0, mh * 0.45);
      q.bezierCurveTo(-mw * 0.6, mh * 0.05, -mw * 0.4, -mh * 0.6, 0, -mh * 0.22);
      q.bezierCurveTo(mw * 0.4, -mh * 0.6, mw * 0.6, mh * 0.05, 0, mh * 0.45);
      q.closePath();
      break;
    case 'star': {
      const r = (Math.min(w, h) / 2) * Math.max(m.w, 0.02);
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r; q[i ? 'lineTo' : 'moveTo'](Math.cos(a) * rr, Math.sin(a) * rr); }
      q.closePath();
      break;
    }
    case 'linear': q.rect(-big, 0, big * 2, big); break;
    case 'mirror': q.rect(-big, -mh / 2, big * 2, mh); break;
    default: q.roundRect(-mw / 2, -mh / 2, mw, mh, ((m.radius || 0) / 100) * (Math.min(mw, mh) / 2));
  }
  p.addPath(q, new DOMMatrix().translate(m.x * w, m.y * h).rotate(m.rotation || 0));
  return p;
}
/** Dessine le clip (paint) sur une image à part, le découpe et l'habille ; renvoie cette image */
function decorate(c, paint, dw, dh, css, smooth, sxF) {
  const k = Math.min(1, 2560 / Math.max(dw, dh)), w = Math.max(1, Math.round(dw * k)), h = Math.max(1, Math.round(dh * k));
  decoCv.width = w;
  decoCv.height = h;
  const x = decoCv.getContext('2d'), m = c.mask, path = outline(c, w, h);
  x.imageSmoothingEnabled = smooth;
  x.filter = css;
  paint(x, w, h);
  x.filter = 'none';
  if (hasMask(c)) {
    decoMask.width = w;
    decoMask.height = h;
    const y = decoMask.getContext('2d'), blur = ((m.feather || 0) / 100) * Math.min(w, h) * 0.25;
    if (blur > 0.3) y.filter = `blur(${blur}px)`;
    y.fill(path);
    x.globalCompositeOperation = m.invert ? 'destination-out' : 'destination-in';
    x.drawImage(decoMask, 0, 0);
  } else if (c.style?.radius > 0) {
    x.globalCompositeOperation = 'destination-in';
    x.fill(path);
  }
  x.globalCompositeOperation = 'source-over';
  if (c.style?.border > 0 && !(hasMask(c) && m.invert)) {
    // le trait reste à l'intérieur du clip : sa taille ne change pas
    x.save();
    x.clip(path);
    x.lineWidth = c.style.border * sxF * k * 2;
    x.strokeStyle = c.style.borderColor;
    x.stroke(path);
    x.restore();
  }
  return decoCv;
}

const offCv = makeCanvas(2, 2), maskCv = makeCanvas(2, 2);
/** mod : { local, alpha, dx, dy, scale, blur, clip(ctx) } — utilisé par les transitions */
export function drawClip(ctx, c, t, W, H, mod = {}, bounds = null) {
  const local = mod.local ?? t - c.start;
  const s = sourceOf(c, local, W, H);
  if (!s) return;
  if (M.compare) c = { ...c, adjust: null, filter: { name: 'none' }, grade: null, overlay: null }; // bouton « avant / après »
  const sxF = W / M.project.width;
  const tf = transformAt(c, local);
  tf.opacity *= mod.alpha ?? 1;
  tf.x += mod.dx || 0;
  tf.y += mod.dy || 0;
  tf.scale *= mod.scale ?? 1;
  tf.blur += mod.blur || 0;
  if (tf.opacity <= 0.001 || tf.scale <= 0.0001) return;
  const cr = c.crop || { l: 0, r: 0, t: 0, b: 0 };
  const sx = cr.l * s.w, sy = cr.t * s.h, sw = Math.max(1, s.w * (1 - cr.l - cr.r)), sh = Math.max(1, s.h * (1 - cr.t - cr.b));
  let bx, by;
  if (s.project) bx = by = sxF;
  else if (s.fill || c.fit === 'fill') { bx = W / s.w; by = H / s.h; }
  else if (c.fit === 'cover') bx = by = Math.max(W / s.w, H / s.h);
  else bx = by = Math.min(W / s.w, H / s.h);
  const dw = sw * bx * tf.scale, dh = sh * by * tf.scale;
  const f = filterOf(c, tf.blur, sxF);
  ctx.save();
  if (mod.clip) mod.clip(ctx);
  ctx.globalAlpha = Math.max(0, Math.min(1, tf.opacity));
  ctx.globalCompositeOperation = c.blend || 'source-over';
  ctx.translate(tf.x * W, tf.y * H);
  ctx.rotate((tf.rotation * Math.PI) / 180);
  ctx.scale(tf.flipH ? -1 : 1, tf.flipV ? -1 : 1);
  ctx.imageSmoothingEnabled = !s.pixel;
  const deco = hasMask(c) || hasStyle(c);
  if (!deco) ctx.filter = f.css;
  // forme qui se remplit pendant le clip (barre de progression) : elle grandit depuis la gauche
  const grow = c.type === 'shape' && c.shape?.progress ? Math.max(0.001, Math.min(1, local / c.duration)) : 1;
  let img = null;
  const ov = c.overlay && M.media.get(c.overlay.media)?.img;
  const grade = effectiveGrade(c), gr = gradeActive(grade);
  if (c.chroma?.enabled || f.tint || ov || gr) {
    // passage par une image intermédiaire : incrustation, teinte et/ou filtre perso (image par-dessus)
    img = c.chroma?.enabled ? chromaKey(s.src, sx, sy, sw, sh, dw, dh, c.chroma) : null;
    if (f.tint || ov || gr) {
      const w = Math.max(1, Math.round(Math.min(dw, 1920))), h = Math.max(1, Math.round(Math.min(dh, 1920)));
      offCv.width = w;
      offCv.height = h;
      const o = offCv.getContext('2d');
      o.imageSmoothingEnabled = !s.pixel;
      if (img) o.drawImage(img, 0, 0, w, h);
      else o.drawImage(s.src, sx, sy, sw, sh, 0, 0, w, h);
      if (f.tint) {
        o.globalCompositeOperation = 'source-atop';
        o.globalAlpha = f.tint[1];
        o.fillStyle = f.tint[0];
        o.fillRect(0, 0, w, h);
      }
      if (ov) {
        // l'image du filtre couvre le clip, mélangée selon son mode, sans dépasser de ses bords
        if (maskCv.width !== w || maskCv.height !== h) { maskCv.width = w; maskCv.height = h; }
        const mk = maskCv.getContext('2d');
        mk.clearRect(0, 0, w, h);
        mk.drawImage(offCv, 0, 0);
        const iw = ov.naturalWidth || ov.width, ih = ov.naturalHeight || ov.height, k = Math.max(w / iw, h / ih);
        o.globalAlpha = Math.max(0, Math.min(1, c.overlay.opacity ?? 0.5));
        o.globalCompositeOperation = c.overlay.blend || 'source-atop';
        o.drawImage(ov, (w - iw * k) / 2, (h - ih * k) / 2, iw * k, ih * k);
        o.globalAlpha = 1;
        o.globalCompositeOperation = 'destination-in';
        o.drawImage(maskCv, 0, 0);
        o.globalCompositeOperation = 'source-over';
      }
      img = offCv;
      // étalonnage avancé (carte graphique)
      if (gr) img = applyGrade(offCv, w, h, grade, Math.floor(local * (M.project.fps || 30)));
    }
  }
  const paint = (x, px, py, w, h) => (img ? x.drawImage(img, 0, 0, Math.max(1, img.width * grow), img.height, px, py, w * grow, h) : x.drawImage(s.src, sx, sy, sw * grow, sh, px, py, w * grow, h));
  if (deco) {
    const d = decorate(c, (x, w, h) => paint(x, 0, 0, w, h), dw, dh, f.css, !s.pixel, sxF);
    if (c.style?.shadow > 0) {
      ctx.shadowColor = c.style.shadowColor;
      ctx.shadowBlur = c.style.shadow * 0.8 * sxF;
      ctx.shadowOffsetY = c.style.shadow * 0.25 * sxF;
    }
    ctx.drawImage(d, -dw / 2, -dh / 2, dw, dh);
  } else paint(ctx, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
  bounds?.push({ id: c.id, cx: tf.x * W, cy: tf.y * H, w: dw, h: dh, rot: (tf.rotation * Math.PI) / 180 });
}

// ---------------------------------------------------------- transitions
// ---------------------------------------------------------- transitions (bibliothèque dans fx.js)
export const TRANSITIONS = { none: 'Aucune', ...Object.fromEntries(TRANSITION_LIST.map((t) => [t.id, t.label])) };
function previousOf(c) {
  const list = clipsOn(c.track).filter((x) => x.type !== 'audio' && x.type !== 'effect' && !x.off);
  const i = list.findIndex((x) => x.id === c.id);
  const prev = list[i - 1];
  return prev && Math.abs(clipEnd(prev) - c.start) < 0.08 ? prev : null;
}
/** Dessine le clip précédent (A) et le clip qui arrive (B) sur deux calques, puis les mélange */
function drawTransition(ctx, c, t, W, H, bounds) {
  const id = c.transition.type;
  if (!TRANSITION_BY_ID[id]) return drawClip(ctx, c, t, W, H, {}, bounds);
  const local = t - c.start, p = local / Math.max(0.01, c.transition.duration);
  const prev = previousOf(c);
  const [A, ax] = layer(0, W, H), [B, bx] = layer(1, W, H);
  if (prev) drawClip(ax, prev, t, W, H, { local: prev.duration + local });
  drawClip(bx, c, t, W, H, {}, bounds);
  applyTransition(ctx, id, A, B, p, W, H);
}

// ---------------------------------------------------------- effets (calques d'effet : s'appliquent à tout ce qui est en dessous)
export const EFFECTS = Object.fromEntries(EFFECT_LIST.map((e) => [e.id, [e.label, e.icon]]));
function applyEffect(ctx, c, local, W, H) {
  applyFx(ctx, c.effect?.type, c.effect?.intensity ?? 0.6, local, c.duration, W, H, { bg: M.project.background.color, fps: M.project.fps });
}

// ---------------------------------------------------------- image complète au temps t
const isActive = (c, t) => !c.off && t >= c.start && t < clipEnd(c);

/** Dessine l'image du montage au temps t dans ctx (taille W × H). Renvoie les contours des clips dessinés. */
export function renderFrame(ctx, t, W, H) {
  const p = M.project;
  const bounds = [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.fillStyle = p.background.color;
  ctx.fillRect(0, 0, W, H);
  // fond flou : la vidéo principale agrandie et floutée derrière (pratique en format vertical)
  if (p.background.type === 'blur') {
    let c = null;
    for (const tr of p.tracks) {
      if (tr.hidden) continue;
      c = clipsOn(tr.id).find((x) => isActive(x, t) && ['video', 'image', 'gif', 'anim'].includes(x.type));
      if (c) break;
    }
    if (c) {
      const s = sourceOf(c, t - c.start, W, H);
      if (s) {
        const k = Math.max(W / s.w, H / s.h) * 1.1;
        ctx.save();
        ctx.filter = `blur(${(p.background.blur || 30) * (W / 1920)}px) brightness(85%)`;
        ctx.drawImage(s.src, (W - s.w * k) / 2, (H - s.h * k) / 2, s.w * k, s.h * k);
        ctx.restore();
      }
    }
  }
  for (const track of p.tracks) {
    if (track.hidden) continue;
    const active = clipsOn(track.id).filter((c) => isActive(c, t) && c.type !== 'audio');
    for (const c of active) {
      if (c.type === 'effect') { applyEffect(ctx, c, t - c.start, W, H); continue; }
      if (c.transition?.type && c.transition.type !== 'none' && t - c.start < c.transition.duration) drawTransition(ctx, c, t, W, H, bounds);
      else drawClip(ctx, c, t, W, H, {}, bounds);
    }
  }
  return bounds;
}

/** Temps « média » d'un clip vidéo/audio au temps t, y compris pendant la transition vers le clip suivant */
export function mediaTimeAt(c, t) {
  return c.in + (t - c.start) * c.speed;
}
/** Le clip doit-il jouer au temps t ? (inclut la « traîne » utilisée par la transition du clip suivant) */
export function playsAt(c, t) {
  if (isActive(c, t)) return true;
  if (c.type !== 'video' || c.off) return false;
  const next = clipsOn(c.track).find((x) => x.type !== 'audio' && x.type !== 'effect' && !x.off && Math.abs(x.start - clipEnd(c)) < 0.08 && x.transition?.type && x.transition.type !== 'none');
  return !!next && t >= next.start && t < next.start + next.transition.duration;
}
export { trackById };
