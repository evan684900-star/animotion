// Effet « Caméra » : une caméra se déplace et zoome sur une grande image, avec des marqueurs qui tombent dessus.
// clip.camera = { cles: [{ t, x, y, largeur }], marqueurs: [{ t, x, y, nom, couleur, icone?, taille? }], police? }
//  - x, y, largeur : en pixels de l'image ; largeur = ce qu'on voit à l'écran (petit = zoomé) ;
//  - t : en secondes DANS le clip d'origine (clip.in + temps écoulé × vitesse) : couper, rogner ou accélérer
//    le clip ne décale donc jamais les étapes ;
//  - icone : { emoji } ou { media } (image du montage). Sans icône : le carré de couleur ;
//  - taille : 0,5 à 4 (absente = 1) ; police : voir POLICES (absente = « classique », celle des premiers projets).
// Une seule fonction de dessin (dessineCarte) pour la fenêtre d'édition, la lecture, l'export et les frames.
import { M, mediaById } from './model.js';
import { makeCanvas } from '../util.js';
import { drawPixelText, measurePixelText, canPixelText } from '../pixelfont.js';
import { Doc, packCanvas } from '../doc.js';

export const FOND = '#11181e';
export const COULEUR = '#f0503e';
/** Polices des noms : id → [nom affiché, police du système]. « pixel » est la police maison (celle de l'outil Texte) */
export const POLICES = {
  pixel: ['Pixel'], classique: ['Classique', 'monospace'],
  ...Object.fromEntries(['Segoe UI', 'Arial', 'Arial Black', 'Impact', 'Georgia', 'Courier New', 'Comic Sans MS', 'Consolas'].map((f) => [f, [f, `"${f}", sans-serif`]])),
};
export const TAILLE_MIN = 0.5, TAILLE_MAX = 4;
const MAX = 500; // étapes ou marqueurs par clip

/** Où est la caméra à l'instant t ? */
export function camera(cles, t) {
  if (t <= cles[0].t) return cles[0];
  for (let i = 0; i < cles.length - 1; i++) {
    const a = cles[i], b = cles[i + 1];
    if (t > b.t) continue;
    let k = (t - a.t) / (b.t - a.t); // 0 au départ, 1 à l'arrivée
    k = k * k * (3 - 2 * k); // départ et arrivée en douceur
    return {
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
      largeur: a.largeur * Math.pow(b.largeur / a.largeur, k), // zoom régulier
    };
  }
  return cles[cles.length - 1];
}

/** Image d'une icône, ou null si elle n'est plus dans le montage (ou pas chargée) : le carré de couleur prend sa place */
function imageIcone(icone) {
  if (!icone?.media || mediaById(icone.media)?.kind !== 'image') return null;
  const img = M.media.get(icone.media)?.img;
  return img && (img.naturalWidth || img.width) ? img : null;
}

/** Nom d'un marqueur en police pixel : des carrés nets, avec un contour noir d'un « pixel » */
function nomPixel(ctx, nom, x, base, u) {
  const s = Math.max(1, Math.round(u * 0.17)), w = measurePixelText(nom, s).w, x0 = Math.round(x - w / 2), y0 = Math.round(base) - 7 * s;
  if (x0 - s > ctx.canvas.width || x0 + w + s < 0 || y0 - s > ctx.canvas.height || y0 + 10 * s < 0) return; // hors de l'image
  for (const dx of [-s, 0, s]) for (const dy of [-s, 0, s]) if (dx || dy) drawPixelText(ctx, nom, x0 + dx, y0 + dy, '#000', s);
  drawPixelText(ctx, nom, x0, y0, '#fff', s);
}

/** Dessine l'image de l'instant t. cam : cadrage imposé (déplacement à la souris dans la fenêtre d'édition) */
export function dessineCarte(ctx, carte, scene, t, cam = camera(scene.cles, t)) {
  const L = ctx.canvas.width, H = ctx.canvas.height;
  const zoom = L / cam.largeur;
  const ecranX = (x) => (x - cam.x) * zoom + L / 2;
  const ecranY = (y) => (y - cam.y) * zoom + H / 2;
  ctx.save();
  ctx.imageSmoothingEnabled = false; // garde les pixels bien nets
  ctx.fillStyle = FOND;
  ctx.fillRect(0, 0, L, H);
  const cw = carte.naturalWidth || carte.width, ch = carte.naturalHeight || carte.height;
  ctx.drawImage(carte, ecranX(0), ecranY(0), cw * zoom, ch * zoom);
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  for (const m of scene.marqueurs) {
    const age = t - m.t;
    if (age < 0) continue; // pas encore apparu
    const x = Math.round(ecranX(m.x)), y = Math.round(ecranY(m.y)), u = (L / 64) * (m.taille ?? 1);
    if (age < 0.75) { // le cercle qui s'élargit
      ctx.strokeStyle = m.couleur;
      ctx.lineWidth = Math.max(1, u / 4);
      ctx.beginPath();
      ctx.ellipse(x, y, u + age * u * 6, (u + age * u * 6) * 0.55, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    const chute = Math.pow(1 - Math.min(1, age / 0.22), 2) * u * 5; // tombe d'en haut
    const img = imageIcone(m.icone);
    if (img) {
      // posée sur le point, dans un carré de 3 u (proportions gardées)
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, k = (u * 3) / Math.max(iw, ih);
      ctx.drawImage(img, Math.round(x - (iw * k) / 2), Math.round(y + u * 0.75 - ih * k - chute), Math.round(iw * k), Math.round(ih * k));
    } else if (m.icone?.emoji) {
      ctx.font = `${Math.round(u * 2.6)}px "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
      ctx.fillStyle = '#fff';
      ctx.fillText(m.icone.emoji, x, y + u * 0.6 - chute);
    } else {
      ctx.fillStyle = '#000';
      ctx.fillRect(x - u * 0.75, y - u * 0.75 - chute, u * 1.5, u * 1.5);
      ctx.fillStyle = m.couleur;
      ctx.fillRect(x - u * 0.5, y - u * 0.5 - chute, u, u);
    }
    if (!m.nom) continue;
    // une langue absente de la police pixel (japonais, russe…) s'écrit avec la police classique
    if (scene.police === 'pixel' && canPixelText(m.nom)) {
      nomPixel(ctx, m.nom, x, y + u * 2.6, u);
      continue;
    }
    ctx.font = `bold ${Math.round(u * 1.6)}px ${POLICES[scene.police]?.[1] || 'monospace'}`;
    ctx.lineWidth = u / 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText(m.nom, x, y + u * 2.6);
    ctx.fillStyle = '#fff';
    ctx.fillText(m.nom, x, y + u * 2.6);
  }
  ctx.restore();
}

// ---------------------------------------------------------- dans le montage
let cv = null; // le même canvas pour tous les clips et toutes les images
/** Image du clip à l'instant t (temps du clip d'origine), à la taille du projet */
export function sourceCamera(c, carte, t) {
  const { width: w, height: h } = M.project;
  cv ||= makeCanvas(w, h);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  dessineCarte(cv.getContext('2d'), carte, c.camera, t);
  return cv;
}
export function libereCamera() {
  if (cv) cv.width = cv.height = 0;
  cv = null;
}

/** Partie du temps d'origine visible dans le clip : [début, fin] */
export const plage = (c) => [c.in, c.in + c.duration * c.speed];
/** Dernier moment utile : dernière étape, ou dernier marqueur (avec une seconde pour le voir) */
export const finUtile = (s) => Math.max(s.cles[s.cles.length - 1].t, ...s.marqueurs.map((m) => m.t + 1));

/** Largeur de caméra qui montre toute l'image */
export const largeurEntiere = (m, W = M.project.width, H = M.project.height) => Math.max(m.width, (m.height * W) / H);
export const sceneParDefaut = (m) => ({ cles: [{ t: 0, x: m.width / 2, y: m.height / 2, largeur: Math.round(largeurEntiere(m)) }], marqueurs: [], police: 'pixel' });

/**
 * Vérifie une liste d'étapes et de marqueurs, et renvoie une copie propre. Erreur claire en français sinon.
 * La même vérification sert à la fenêtre, à Claude et à l'ouverture d'un projet.
 */
export function verifieScene({ cles, marqueurs = [], police } = {}) {
  const faux = (m) => { throw new Error(m); };
  const nb = (v, quoi) => (typeof v === 'number' && Number.isFinite(v) ? v : faux(`${quoi} doit être un nombre (reçu : ${JSON.stringify(v) ?? 'rien'}).`));
  const objet = (o, ou) => (o && typeof o === 'object' && !Array.isArray(o) ? o : faux(`${ou} doit être un objet.`));
  if (!Array.isArray(cles) || !cles.length) faux('Il faut au moins une étape { t, x, y, largeur }.');
  if (!Array.isArray(marqueurs)) faux('marqueurs doit être une liste.');
  if (cles.length > MAX || marqueurs.length > MAX) faux(`Maximum ${MAX} étapes et ${MAX} marqueurs par clip.`);
  if (police !== undefined && !Object.hasOwn(POLICES, police)) faux(`Police « ${police} » inconnue. Choix : ${Object.keys(POLICES).join(', ')}.`);
  const temps = (o, ou) => (nb(o.t, `${ou} : t`) < 0 ? faux(`${ou} : t doit être positif ou nul (reçu : ${o.t}).`) : o.t);
  const etapes = cles.map((k, i) => {
    const ou = `Étape ${i + 1}`;
    objet(k, ou);
    const e = { t: temps(k, ou), x: nb(k.x, `${ou} : x`), y: nb(k.y, `${ou} : y`), largeur: nb(k.largeur, `${ou} : largeur`) };
    if (e.largeur <= 0) faux(`${ou} : la largeur doit être positive (reçu : ${e.largeur}).`);
    if (e.largeur < 1) faux(`${ou} : la largeur doit être d’au moins 1 pixel (reçu : ${e.largeur}).`);
    return e;
  });
  for (let i = 1; i < etapes.length; i++) {
    if (etapes[i].t <= etapes[i - 1].t) faux(`Les étapes doivent être dans l’ordre du temps : l’étape ${i + 1} (t = ${etapes[i].t}) doit venir après l’étape ${i} (t = ${etapes[i - 1].t}).`);
  }
  const reperes = marqueurs.map((k, i) => {
    const ou = `Marqueur ${i + 1}`;
    objet(k, ou);
    const m = { t: temps(k, ou), x: nb(k.x, `${ou} : x`), y: nb(k.y, `${ou} : y`), nom: String(k.nom ?? '').slice(0, 80), couleur: k.couleur ?? COULEUR };
    if (!/^#[0-9a-f]{6}$/i.test(m.couleur)) faux(`${ou} : couleur au format #rrggbb (reçu : ${JSON.stringify(m.couleur)}).`);
    if (k.taille !== undefined) {
      const v = nb(k.taille, `${ou} : taille`);
      if (v < TAILLE_MIN || v > TAILLE_MAX) faux(`${ou} : la taille doit être entre ${TAILLE_MIN} et ${TAILLE_MAX} (reçu : ${v}).`);
      if (v !== 1) m.taille = v;
    }
    const { emoji, media } = k.icone || {};
    if (media) m.icone = { media: String(media) };
    else if (emoji) m.icone = { emoji: String(emoji).slice(0, 16) };
    return m;
  });
  return { cles: etapes, marqueurs: reperes, ...(police && police !== 'classique' ? { police } : {}) };
}

/** Pose l'effet sur un clip image (l'appelant fait commit) */
export function poseCamera(c, scene) {
  const propre = verifieScene(scene);
  // une image n'a pas de « début » à elle : la première fois, le temps des étapes part du début du clip
  if (!c.camera) c.in = 0;
  c.camera = propre;
}
/** Allonge le clip jusqu'à l'instant t (temps d'origine) ; les clips suivants de la ligne sont poussés d'autant */
export function allonge(c, t) {
  const fin = c.start + c.duration, dur = (t - c.in) / c.speed, plus = dur - c.duration;
  if (plus <= 0) return;
  c.duration = dur;
  for (const x of M.project.clips) if (x.id !== c.id && x.track === c.track && x.start >= fin - 1e-6) x.start += plus;
}

// ---------------------------------------------------------- convertir en frames (éditeur pixel)
export const nbFrames = (c, fps) => Math.max(1, Math.round(c.duration * fps));
/** Poids des images une fois ouvertes (4 octets par pixel), et niveau d'avertissement : 0 rien, 1 lourd, 2 très lourd */
export function poids(frames, w, h) {
  const octets = frames * w * h * 4;
  return { octets, niveau: octets > 1e9 || frames > 1500 ? 2 : octets > 15e7 || frames > 200 ? 1 : 0 };
}
/** Crée un projet pixel, une frame après l'autre : un seul canvas de travail, chaque frame est rangée compressée */
export async function creerFrames(c, carte, { w, h, fps }, { onProgress, annule } = {}) {
  const d = Doc.create('pixel', w, h, fps), total = nbFrames(c, fps), work = makeCanvas(w, h);
  const ctx = work.getContext('2d', { willReadFrequently: true }), calque = d.layers[0].id;
  let pause = performance.now();
  for (let f = 0; f < total; f++) {
    if (f) d.frames.push(d.makeFrame());
    dessineCarte(ctx, carte, c.camera, c.in + (f / fps) * c.speed);
    const p = packCanvas(work), k = d.key(calque, d.frames[f].id);
    d.cels.set(k, p);
    d.flags.set(k, !p.empty);
    if (performance.now() - pause > 60) {
      onProgress?.((f + 1) / total, f + 1, total);
      await new Promise((r) => setTimeout(r));
      if (annule?.()) return null;
      pause = performance.now();
    }
  }
  return d;
}
