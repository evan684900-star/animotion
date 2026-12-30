// Effet « Caméra » : une caméra se déplace et zoome sur une grande image, avec des marqueurs qui tombent dessus.
// clip.camera = { cles: [{ t, x, y, largeur }], marqueurs: [{ t, x, y, nom, couleur, icone?, taille? }], police?,
//   trajets?: [{ media, gauche?, hauteur, pointilles?, etapes: [{ t, x, y }] }] }
//  - x, y, largeur : en pixels de l'image ; largeur = ce qu'on voit à l'écran (petit = zoomé) ;
//  - t : en secondes DANS le clip d'origine (clip.in + temps écoulé × vitesse) : couper, rogner ou accélérer
//    le clip ne décale donc jamais les étapes ;
//  - icone : { emoji } ou { media } (image du montage). Sans icône : le carré de couleur ;
//  - taille : 0,5 à 4 (absente = 1) ; police : voir POLICES (absente = « classique », celle des premiers projets) ;
//  - trajets : un personnage (image ou GIF du montage, media) qui va d'étape en étape. Ses pieds sont sur le point ; hauteur
//    en pixels de l'image, donc il grandit avec le zoom. gauche : image pour aller à gauche (absente = media retournée,
//    la même que media = jamais retournée). pointilles : couleur du chemin déjà parcouru (absente = pas de pointillés).
// Une seule fonction de dessin (dessineCarte) pour la fenêtre d'édition, la lecture, l'export et les frames.
import { M, mediaById } from './model.js';
import { gifFrame } from './media.js';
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

// ---------------------------------------------------------- trajets
/** Où est le personnage à l'instant t ? null avant le départ. Vitesse constante entre deux étapes ; il reste à l'arrivée */
export function position(etapes, t) {
  if (t < etapes[0].t) return null;
  let i = 0;
  while (i < etapes.length - 1 && t >= etapes[i + 1].t) i++;
  const a = etapes[i], b = etapes[i + 1], k = b ? (t - a.t) / (b.t - a.t) : 0;
  // sens : celui du dernier déplacement horizontal ; avant le premier, celui du prochain
  let sens = 0;
  for (let j = b ? i : i - 1; j >= 0 && !sens; j--) sens = Math.sign(etapes[j + 1].x - etapes[j].x);
  for (let j = i; j < etapes.length - 1 && !sens; j++) sens = Math.sign(etapes[j + 1].x - etapes[j].x);
  return { x: b ? a.x + (b.x - a.x) * k : a.x, y: b ? a.y + (b.y - a.y) * k : a.y, i, k, gauche: sens < 0, bouge: !!b && (a.x !== b.x || a.y !== b.y) };
}
/** Hauteur de départ d'un personnage : bien visible avec le zoom de cet instant */
export const hauteurParDefaut = (cles, t) => Math.max(4, Math.round(camera(cles, t).largeur / 14));

/** Image d'un personnage à l'instant t de son GIF, ou null si elle n'est plus dans le montage */
function imageTrajet(id, t) {
  const m = mediaById(id), rt = m && M.media.get(id);
  if (!rt || (m.kind !== 'image' && m.kind !== 'gif')) return null;
  const im = gifFrame(rt, t) || rt.img;
  return im && (im.naturalWidth || im.width) ? im : null;
}
/** Le chemin parcouru : des points à intervalles réguliers, fixes sur l'image */
function pointilles(ctx, j, p, X, Y, zoom) {
  const E = j.etapes, long = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  let total = 0;
  for (let i = 1; i < E.length; i++) total += long(E[i - 1], E[i]);
  const pas = Math.max(j.hauteur * 0.35, total / 2000), r = Math.max(1, Math.round(j.hauteur * zoom * 0.05)), bord = Math.max(1, Math.round(r / 2));
  const L = ctx.canvas.width + r * 2, H = ctx.canvas.height + r * 2, pts = [];
  let reste = 0; // distance entre le début du segment et son premier point
  for (let i = 0; i <= p.i && i < E.length - 1; i++) {
    const a = E[i], b = E[i + 1], d = long(a, b), fin = i === p.i ? d * p.k : d;
    let q = reste;
    for (; q < fin; q += pas) {
      const x = Math.round(X(a.x + ((b.x - a.x) * q) / d)), y = Math.round(Y(a.y + ((b.y - a.y) * q) / d));
      if (x > -r * 2 && y > -r * 2 && x < L && y < H) pts.push(x, y);
    }
    reste = q - d;
  }
  ctx.fillStyle = '#000';
  for (let i = 0; i < pts.length; i += 2) ctx.fillRect(pts[i] - r - bord, pts[i + 1] - r - bord, (r + bord) * 2, (r + bord) * 2);
  ctx.fillStyle = j.pointilles;
  for (let i = 0; i < pts.length; i += 2) ctx.fillRect(pts[i] - r, pts[i + 1] - r, r * 2, r * 2);
}
function personnage(ctx, j, p, t, X, Y, zoom) {
  // à l'arrêt, le GIF s'arrête aussi (sinon il marcherait sur place)
  const gt = p.bouge ? t - j.etapes[0].t : 0, x = Math.round(X(p.x)), y = Math.round(Y(p.y)), h = Math.max(1, Math.round(j.hauteur * zoom));
  const aGauche = p.gauche && j.gauche ? imageTrajet(j.gauche, gt) : null, im = aGauche || imageTrajet(j.media, gt);
  if (!im) { // image supprimée du montage : un carré de couleur
    const c = Math.max(2, Math.round(h / 2)), b = Math.max(1, Math.round(c / 6));
    ctx.fillStyle = '#000';
    ctx.fillRect(x - Math.round(c / 2) - b, y - c - b, c + b * 2, c + b * 2);
    ctx.fillStyle = j.pointilles || COULEUR;
    ctx.fillRect(x - Math.round(c / 2), y - c, c, c);
    return;
  }
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height, w = Math.max(1, Math.round((h * iw) / ih));
  ctx.save();
  ctx.translate(x, y);
  if (p.gauche && !aGauche) ctx.scale(-1, 1);
  ctx.drawImage(im, -Math.round(w / 2), -h, w, h);
  ctx.restore();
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
  // pointillés sous les marqueurs, personnages par-dessus
  const trajets = (scene.trajets || []).map((j) => [j, position(j.etapes, t)]).filter(([, p]) => p);
  for (const [j, p] of trajets) if (j.pointilles) pointilles(ctx, j, p, ecranX, ecranY, zoom);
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
  for (const [j, p] of trajets) personnage(ctx, j, p, t, ecranX, ecranY, zoom);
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
/** Dernier moment utile : dernière étape (de la caméra ou d'un trajet), ou dernier marqueur (avec une seconde pour le voir) */
export const finUtile = (s) => Math.max(s.cles[s.cles.length - 1].t, ...s.marqueurs.map((m) => m.t + 1), ...(s.trajets || []).map((j) => j.etapes[j.etapes.length - 1].t));

/** Largeur de caméra qui montre toute l'image */
export const largeurEntiere = (m, W = M.project.width, H = M.project.height) => Math.max(m.width, (m.height * W) / H);
export const sceneParDefaut = (m) => ({ cles: [{ t: 0, x: m.width / 2, y: m.height / 2, largeur: Math.round(largeurEntiere(m)) }], marqueurs: [], police: 'pixel' });

/**
 * Vérifie une liste d'étapes et de marqueurs, et renvoie une copie propre. Erreur claire en français sinon.
 * La même vérification sert à la fenêtre, à Claude et à l'ouverture d'un projet.
 */
export function verifieScene({ cles, marqueurs = [], police, trajets = [] } = {}) {
  const faux = (m) => { throw new Error(m); };
  const nb = (v, quoi) => (typeof v === 'number' && Number.isFinite(v) ? v : faux(`${quoi} doit être un nombre (reçu : ${JSON.stringify(v) ?? 'rien'}).`));
  const objet = (o, ou) => (o && typeof o === 'object' && !Array.isArray(o) ? o : faux(`${ou} doit être un objet.`));
  if (!Array.isArray(cles) || !cles.length) faux('Il faut au moins une étape { t, x, y, largeur }.');
  if (!Array.isArray(marqueurs)) faux('marqueurs doit être une liste.');
  if (!Array.isArray(trajets)) faux('trajets doit être une liste.');
  if (trajets.length > 50) faux('Maximum 50 trajets par clip.');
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
  const chemins = trajets.map((k, i) => {
    const ou = `Trajet ${i + 1}`;
    objet(k, ou);
    if (!k.media) faux(`${ou} : il manque l’image du personnage.`);
    if (!Array.isArray(k.etapes) || !k.etapes.length) faux(`${ou} : il faut au moins une étape { t, x, y }.`);
    if (k.etapes.length > MAX) faux(`${ou} : maximum ${MAX} étapes.`);
    const j = { media: String(k.media), hauteur: nb(k.hauteur, `${ou} : hauteur`), etapes: k.etapes.map((e, n) => {
      const la = `${ou}, étape ${n + 1}`;
      objet(e, la);
      return { t: temps(e, la), x: nb(e.x, `${la} : x`), y: nb(e.y, `${la} : y`) };
    }) };
    if (j.hauteur < 1 || j.hauteur > 20000) faux(`${ou} : la hauteur doit être entre 1 et 20000 pixels (reçu : ${j.hauteur}).`);
    for (let n = 1; n < j.etapes.length; n++) if (j.etapes[n].t <= j.etapes[n - 1].t) faux(`${ou} : les étapes doivent être dans l’ordre du temps : l’étape ${n + 1} (t = ${j.etapes[n].t}) doit venir après l’étape ${n} (t = ${j.etapes[n - 1].t}).`);
    if (k.gauche) j.gauche = String(k.gauche);
    if (k.pointilles) {
      if (!/^#[0-9a-f]{6}$/i.test(k.pointilles)) faux(`${ou} : couleur des pointillés au format #rrggbb (reçu : ${JSON.stringify(k.pointilles)}).`);
      j.pointilles = k.pointilles;
    }
    return j;
  });
  return { cles: etapes, marqueurs: reperes, ...(police && police !== 'classique' ? { police } : {}), ...(chemins.length ? { trajets: chemins } : {}) };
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
