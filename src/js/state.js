import { PALETTES } from './palettes.js';

export const app = {
  doc: null,
  mode: 'pixel',
  tool: 'pencil',
  color: '#29adff',
  color2: '#000000',
  pixelSize: 1,
  vectorSize: 4,
  pixelBrush: localStorage.getItem('animotion.pixelBrush') || 'square', // forme du crayon pixel
  vectorBrush: localStorage.getItem('animotion.vectorBrush') || 'round', // style du pinceau vectoriel
  fillShapes: false,
  // pixel art : symétrie en direct, trait « pixel perfect », baguette magique
  symH: localStorage.getItem('animotion.symH') === '1',
  symV: localStorage.getItem('animotion.symV') === '1',
  pixelPerfect: localStorage.getItem('animotion.pixelPerfect') !== '0',
  shading: localStorage.getItem('animotion.shading') === '1', // crayon « Ombrage »
  wandMode: localStorage.getItem('animotion.wandMode') || 'part', // 'color' | 'part' | 'object'
  wandTol: +(localStorage.getItem('animotion.wandTol') || 30),
  wandContig: true,
  // dégradé : 'linear' | 'radial', rendu 'dither' (tramé) | 'smooth' (lisse) | 'steps' (par paliers)
  gradKind: localStorage.getItem('animotion.gradKind') || 'linear',
  gradStyle: localStorage.getItem('animotion.gradStyle') || 'dither',
  gradSteps: +(localStorage.getItem('animotion.gradSteps') || 4),
  gradKeep: localStorage.getItem('animotion.gradKeep') === '1',
  // mode tuile (pixel art) : '' | 'x' | 'y' | 'xy' — le dessin se répète et se raccorde sur les bords
  tile: '',
  wandAll: localStorage.getItem('animotion.wandAll') === '1',
  smoothing: true,
  pressure: localStorage.getItem('animotion.pressure') !== '0', // pression du stylet (tablette graphique)
  layerIndex: 0,
  frameIndex: 0,
  zoom: 1,
  panX: 0,
  panY: 0,
  showGrid: true,
  showRulers: false,
  gridMajor: 8,
  // réglages de la grille (onglet Grille), mémorisés entre les sessions
  grid: {
    pixelLines: true, // une ligne par pixel (mode pixel)
    step: 0, // pas de la grille en mode dessin (0 = automatique selon le zoom)
    subdiv: 4, // grande ligne toutes les N cases (mode dessin)
    style: 'lines', // 'lines' | 'dots'
    color: '#a0bef0',
    majorColor: '', // vide = couleur d'accent
    opacity: 50,
    snap: false, // magnétisme (mode dessin)
    checker: true, // damier de transparence
    bg: '#161a22',
    ...(JSON.parse(localStorage.getItem('animotion.grid') || 'null') || {}),
  },
  onion: { enabled: false, before: 1, after: 1, opacity: 40 },
  guides: '', // repères : '' | 'center' (axes du milieu) | 'thirds' (règle des tiers)
  playing: false,
  reveal: null, // { frameId, canvas } : animation redessinée à l'écran (reveal.js)
  playMode: 'loop',
  playTag: null, // tag d'animation choisi : la lecture boucle sur ses frames
  filePath: null,
  fileName: 'Sans titre',
  dirty: false,
  sel: null, // sélection pixel {x,y,w,h}
  allLayers: false, // calque « Tout » : la sélection agit sur tous les calques
  floating: null, // pixels flottants {canvas,x,y,before,layerId,frameId}
  clipboard: null,
  vsel: new Set(), // ids des formes vectorielles sélectionnées
  marquee: null,
  hover: null,
  recentColors: [],
  palette: [...PALETTES['Animotion'].colors],
  paletteName: 'Animotion',
  render: { scale: 1, transparent: true, bg: '#000000', gifLoop: true },
  accent: '#2f8cff',
  lastBackup: null, // heure de la dernière copie de secours
};

// Petit bus d'événements
const handlers = {};
export function on(ev, fn) {
  (handlers[ev] ||= []).push(fn);
}
export function emit(ev, data) {
  (handlers[ev] || []).forEach((f) => f(data));
}

let uiPending = false;
export function refreshUI() {
  renderVersion.n++;
  if (uiPending) return;
  uiPending = true;
  requestAnimationFrame(() => {
    uiPending = false;
    emit('ui');
  });
}

// Crochets remplis par d'autres modules (évite les imports circulaires au chargement)
export const hooks = {
  commitPending: () => {},
  montage: null, // rempli par montage/index.js : { isOpen, dirty, name, save, close… }
};
/** Le mode montage est-il affiché ? */
export const montageOpen = () => !!hooks.montage?.isOpen();

// filet de sécurité : un numéro de calque ou de frame invalide (NaN, hors limites) est ramené dans les clous
// au lieu de faire planter l'affichage en boucle
const fixIndex = (v, n) => (Number.isInteger(v) && v >= 0 && v < n ? v : Math.max(0, Math.min(n - 1, Math.round(+v) || 0)));
export const curLayer = () => app.doc.layers[(app.layerIndex = fixIndex(app.layerIndex, app.doc.layers.length))];
export const curFrame = () => app.doc.frames[(app.frameIndex = fixIndex(app.frameIndex, app.doc.frames.length))];

/** Numéro de version de ce qui est affiché : change à chaque modification (la vue garde son image tant qu'il ne bouge pas) */
export const renderVersion = { n: 0 };
export function markDirty() {
  renderVersion.n++;
  if (!app.dirty) {
    app.dirty = true;
    emit('title');
  }
  emit('changed'); // déclenche la copie de secours
}

export function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem('animotion.' + key));
    localStorage.setItem('animotion.' + key, JSON.stringify(value));
  } catch {
    return null;
  }
}
