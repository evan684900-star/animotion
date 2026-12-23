// Mode Montage : import des médias (vidéo, audio, image, GIF animé, animation Animotion), miniatures, ondes sonores
import { M, mediaById, emitChange } from './model.js';
import { newId, Doc } from '../doc.js';
import { isTauri, readPath, portableReady, portableDir, joinPath, fileUrl, assetUrl, mediaReady, writeBlobToPath } from '../platform.js';
import { streamPeaks } from './audiostream.js';
import { makeCanvas, ctx2d, loadImage, parseLooseJSON, bytesToDataURL } from '../util.js';
import { compositeFrame } from '../render.js';
import { toast } from '../dialogs.js';

const T = window.__TAURI__;
export const EXT = {
  video: ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv'],
  audio: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus', 'weba'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'svg', 'avif'],
  gif: ['gif'],
  anim: ['animo'],
};
const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', weba: 'audio/webm',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif', gif: 'image/gif',
};
const ext = (name) => (String(name).split('.').pop() || '').toLowerCase();
export const kindOf = (name) => Object.keys(EXT).find((k) => EXT[k].includes(ext(name))) || null;
export const ALL_EXT = Object.values(EXT).flat();
/** Vidéos et sons : lus morceau par morceau sur le disque, jamais chargés en entier en mémoire */
export const streamable = (name) => ['video', 'audio'].includes(kindOf(name));

const once = (el, ev, ms = 8000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('délai dépassé')), ms);
    el.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(t); rej(new Error('fichier illisible')); }, { once: true });
  });

/**
 * Ajoute un média au projet. file = { name, path, bytes, blob } : un chemin seul suffit pour une vidéo ou un son
 * (lus directement sur le disque), un Blob (fichier glissé) est lu à la demande.
 */
export async function addMedia(file, extra = {}) {
  const kind = extra.kind || kindOf(file.name);
  if (!kind) throw new Error(`format non pris en charge (${file.name})`);
  const entry = { id: newId(), kind, name: file.name, path: file.path || null, duration: 0, width: 0, height: 0, hasAudio: false, ...extra.entry };
  const rt = { thumbs: [] };
  M.media.set(entry.id, rt);
  try {
    await hydrate(entry, rt, file, extra.animo);
  } catch (e) {
    M.media.delete(entry.id);
    throw e;
  }
  // dans l'appli : on garde une copie des fichiers sans chemin (glisser-déposer, voix off, image figée…)
  if (isTauri && !entry.path && kind !== 'anim') {
    try { entry.path = await storeCopy(entry, file.bytes || rt.blob); } catch {}
  }
  // scène sans fichier (envoyée depuis le dessin) : rangée une fois sur le disque, le montage pointe vers elle
  if (isTauri && !entry.path && kind === 'anim' && extra.animo) {
    try { entry.path = await storeCopy({ ...entry, name: entry.name.replace(/\.animo$/i, '') + '.animo' }, new Blob([JSON.stringify(extra.animo)])); } catch {}
  }
  M.project.media.push(entry);
  emitChange('media');
  return entry;
}

/** Ajoute l'animation Animotion ouverte (ou un projet .animo, avec son chemin) comme média */
export async function addAnimation(obj, name, path = null) {
  return addMedia({ name: name || 'Animation', bytes: null, path }, { kind: 'anim', animo: obj });
}

async function storeCopy(entry, data) {
  await portableReady;
  const safe = entry.name.replace(/[\\/:*?"<>|]/g, '_');
  // mode portable : les copies vont sur la clé, sinon dans les données de l'appli sur le PC
  const path = portableDir('Médias du montage') ? joinPath(portableDir('Médias du montage'), `${entry.id}_${safe}`) : await T.path.join(await T.path.appDataDir(), 'montage-medias', `${entry.id}_${safe}`);
  if (data instanceof Blob) await writeBlobToPath(data, path); // gros fichier : écrit par morceaux
  else await T.core.invoke('write_file', data, { headers: { 'x-path': encodeURIComponent(path) } });
  return path;
}

/** Prépare un média en mémoire (adresse lisible, taille, durée, miniatures, onde) */
async function hydrate(entry, rt, file, animo) {
  const k = entry.kind;
  if (k === 'anim') {
    // La scène n'est jamais gardée DANS le projet du montage : chaque modification du montage le transforme en
    // texte (historique, copie de secours) et une scène pèse vite des dizaines de Mo. Le montage pointe vers
    // son fichier .animo ; seule la version prête à afficher (compressée) reste en mémoire.
    const obj = animo || entry.animo || (entry.path ? parseAnimo((await readPath(entry.path)).bytes) : null);
    if (!obj || obj.mode === 'montage') throw new Error('ce projet n’est pas une animation');
    delete entry.animo;
    const doc = await Doc.load(obj);
    rt.doc = doc;
    rt.cum = [];
    let acc = 0;
    doc.frames.forEach((_, i) => { acc += doc.duration(i); rt.cum.push(acc); });
    rt.total = acc / 1000;
    entry.duration = rt.total;
    entry.width = doc.width;
    entry.height = doc.height;
    entry.pixel = doc.mode === 'pixel';
    const s = Math.max(1, Math.floor(96 / Math.max(doc.width, doc.height))) || 96 / Math.max(doc.width, doc.height);
    rt.thumbs = [{ t: 0, c: compositeFrame(doc, 0, doc.mode === 'pixel' ? s : Math.min(1, 96 / doc.width)) }];
    return;
  }
  // Avant, le fichier entier passait en mémoire et y était recopié 3 ou 4 fois : une vidéo de quelques minutes
  // suffisait à faire planter l'affichage dès l'import. Maintenant :
  //  - vidéo / son avec un chemin (appli) : lus directement sur le disque, morceau par morceau ;
  //  - sinon : gardés dans un Blob (rangé par Chromium hors de la page, sur disque si besoin), lus à la demande.
  const type = MIME[ext(entry.name)] || '';
  const { bytes = null, blob = null } = file || {};
  if ((k === 'video' || k === 'audio') && !bytes && !blob && entry.path && isTauri) {
    await mediaReady;
    rt.url = fileUrl(entry.path);
  } else {
    rt.blob = blob || (bytes ? new Blob([bytes], { type }) : entry.path ? new Blob([(await readPath(entry.path)).bytes], { type }) : null);
    if (!rt.blob) throw new Error('introuvable');
    rt.url = URL.createObjectURL(rt.blob);
  }
  if (k === 'image') {
    rt.img = await loadImage(rt.url);
    entry.width = rt.img.naturalWidth || rt.img.width;
    entry.height = rt.img.naturalHeight || rt.img.height;
    rt.thumbs = [{ t: 0, c: thumbOf(rt.img, entry.width, entry.height) }];
    return;
  }
  if (k === 'gif') {
    if ('ImageDecoder' in window) {
      try {
        const dec = new ImageDecoder({ data: bytes || new Uint8Array(await rt.blob.arrayBuffer()), type: 'image/gif' });
        await dec.tracks.ready;
        const n = Math.min(dec.tracks.selectedTrack.frameCount, 400);
        rt.frames = [];
        let acc = 0;
        for (let i = 0; i < n; i++) {
          const { image } = await dec.decode({ frameIndex: i });
          const c = makeCanvas(image.displayWidth, image.displayHeight);
          c.getContext('2d').drawImage(image, 0, 0);
          const dur = (image.duration || 100000) / 1e6; // microsecondes -> secondes
          image.close();
          acc += Math.max(0.02, dur);
          rt.frames.push({ c, end: acc });
        }
        rt.total = acc;
        entry.duration = acc;
        entry.width = rt.frames[0].c.width;
        entry.height = rt.frames[0].c.height;
        rt.thumbs = [{ t: 0, c: thumbOf(rt.frames[0].c, entry.width, entry.height) }];
        return;
      } catch {}
    }
    // pas de décodeur d'animation : image fixe
    entry.kind = 'image';
    return hydrate(entry, rt, { blob: rt.blob });
  }
  if (k === 'video' || k === 'audio') {
    const el = document.createElement(k);
    el.preload = 'auto';
    el.muted = true;
    el.crossOrigin = 'anonymous'; // servie par le serveur local : les images restent lisibles (aperçus, export)
    el.src = rt.url;
    try {
      await once(el, 'loadedmetadata');
    } catch (e) {
      // le serveur local ne répond pas : on repasse par l'adresse interne de Tauri
      if (!entry.path || !/^http:\/\/127\.0\.0\.1:/.test(rt.url)) throw e;
      rt.url = assetUrl(entry.path);
      el.removeAttribute('crossorigin');
      el.src = rt.url;
      await once(el, 'loadedmetadata');
    }
    if (!Number.isFinite(el.duration)) {
      // fichier sans durée dans son en-tête (enregistrement du navigateur) : un saut tout au bout la fait calculer
      await new Promise((res) => {
        const t = setTimeout(res, 4000);
        el.addEventListener('durationchange', () => Number.isFinite(el.duration) && (clearTimeout(t), res()));
        el.currentTime = 1e9;
      });
      el.currentTime = 0;
    }
    entry.duration = Number.isFinite(el.duration) ? el.duration : 0;
    if (k === 'video') {
      entry.width = el.videoWidth;
      entry.height = el.videoHeight;
      if (!el.videoWidth) {
        // le son se lit mais pas l'image : format vidéo que Windows ne décode pas (souvent HEVC / H.265 des téléphones)
        entry.noPicture = true;
        toast(`« ${entry.name} » : l’image de cette vidéo ne peut pas être lue sur ce PC (souvent le format HEVC / H.265 des téléphones) : elle restera noire. Convertis-la en MP4 H.264, ou installe l’extension « Vidéo HEVC » de Microsoft.`, 'warn', 12000);
      } else track(entry, makeThumbs(entry, rt, el)).catch(() => {});
    }
    track(entry, makePeaks(entry, rt).catch(() => false)).then((ok) => {
      if (k === 'video') entry.hasAudio = ok;
      emitChange('media');
    });
    if (k === 'audio') entry.hasAudio = true;
  }
}

// ---------------------------------------------------------- travail en arrière-plan (miniatures, forme d'onde)
// Après l'ouverture ou l'import, l'appli lit encore les vidéos pour les miniatures et le son : la lecture peut
// saccader un peu pendant ce temps. On le compte pour l'afficher (« Chargement… » sur l'aperçu).
const busy = new Map(); // id du média → { name, n } (tâches en cours)
export const backgroundWork = () => [...busy.values()].map((b) => b.name);
function track(entry, promise) {
  const b = busy.get(entry.id) || { name: entry.name, n: 0 };
  b.n++;
  busy.set(entry.id, b);
  emitChange('loading');
  const end = () => {
    if (--b.n <= 0) busy.delete(entry.id);
    emitChange('loading');
  };
  promise.then(end, end);
  return promise;
}

function thumbOf(src, w, h, H = 54) {
  const c = makeCanvas(Math.max(1, Math.round((w / h) * H)), H);
  const x = c.getContext('2d');
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

async function makeThumbs(entry, rt, el) {
  if (el.readyState < 2) await once(el, 'loadeddata');
  const n = Math.max(1, Math.min(24, Math.ceil(entry.duration / 2)));
  for (let i = 0; i < n; i++) {
    const t = (entry.duration * (i + 0.5)) / n;
    el.currentTime = t;
    try { await once(el, 'seeked', 4000); } catch { break; }
    rt.thumbs.push({ t, c: thumbOf(el, entry.width, entry.height) });
    if (i === 0 || i === n - 1) emitChange('media');
  }
  el.removeAttribute('src');
  el.load();
}

async function makePeaks(entry, rt) {
  const p = await streamPeaks(rt); // piste son lue par morceaux : pas de copie du fichier entier
  if (!p) return false;
  rt.peaks = { rate: p.rate, data: p.data };
  if (!entry.duration) entry.duration = p.duration;
  return true;
}

// ---------------------------------------------------------- frames d'une animation / d'un GIF
/** Canvas de la frame d'animation au temps t (secondes, déjà décalé par in/vitesse), mis en cache */
export function animFrame(entry, rt, t, W, H, loop = true) {
  if (!rt?.doc) return null;
  const total = rt.total || 0.001;
  let ms = (loop ? ((t % total) + total) % total : Math.min(t, total - 0.0001)) * 1000;
  let fi = rt.cum.findIndex((c) => ms < c);
  if (fi < 0) fi = rt.cum.length - 1;
  const d = rt.doc;
  // pixel art : image à sa taille d'origine, le moteur l'agrandit sans flou. Avant, chaque image était gardée
  // agrandie à la taille de la vidéo (8 Mo en 1080p) et jusqu'à 400 par scène : plusieurs Go, l'appli plantait.
  const s = d.mode === 'pixel' ? 1 : Math.min(Math.min(W / d.width, H / d.height), 4);
  const key = entry.id + '|' + fi + '|' + s;
  let c = animCache.get(key);
  if (c) {
    animCache.delete(key); // le plus récent en dernier
    animCache.set(key, c);
    return c;
  }
  c = compositeFrame(d, fi, s);
  animCache.set(key, c);
  animBytes += c.width * c.height * 4;
  for (const [k, v] of animCache) {
    if (animBytes <= ANIM_BUDGET || animCache.size <= 2) break;
    animCache.delete(k);
    animBytes -= v.width * v.height * 4;
  }
  return c;
}
// images des animations déjà calculées, toutes scènes confondues, avec un plafond de mémoire
const ANIM_BUDGET = 128 * 1024 * 1024;
const animCache = new Map();
let animBytes = 0;
export function clearAnimCache() {
  animCache.clear();
  animBytes = 0;
}
export function gifFrame(rt, t, loop = true) {
  if (!rt?.frames?.length) return null;
  const total = rt.total;
  const x = loop ? ((t % total) + total) % total : Math.min(t, total - 0.0001);
  return (rt.frames.find((f) => x < f.end) || rt.frames[rt.frames.length - 1]).c;
}

// ---------------------------------------------------------- ouverture / enregistrement d'un projet
/** Retrouve un média déplacé : autre lettre de lecteur (clé USB branchée sur un autre PC), dossier du projet, dossier portable… */
async function findMoved(path, projectPath) {
  const base = path.split(/[\\/]/).pop();
  const tries = [];
  const drive = (p) => (/^[a-z]:/i.test(p || '') ? p.slice(0, 2) : null);
  if (drive(path) && drive(projectPath) && drive(path).toUpperCase() !== drive(projectPath).toUpperCase()) tries.push(drive(projectPath) + path.slice(2));
  if (projectPath) {
    const dir = projectPath.replace(/[\\/][^\\/]*$/, '');
    tries.push(joinPath(dir, base), joinPath(dir, 'Médias du montage', base), joinPath(dir, '..', 'Médias du montage', base));
  }
  await portableReady;
  if (portableDir('Médias du montage')) tries.push(joinPath(portableDir('Médias du montage'), base));
  for (const p of tries) {
    // vidéo / son : on vérifie seulement que le fichier est là (sans le lire en entier)
    if (streamable(base)) {
      await mediaReady;
      try { if ((await fetch(fileUrl(p), { headers: { Range: 'bytes=0-0' } })).ok) return { path: p, bytes: null }; } catch {}
      continue;
    }
    try { return await readPath(p); } catch {}
  }
  return null;
}

export async function loadProjectMedia(project, onProgress, projectPath = null) {
  let i = 0;
  for (const entry of project.media) {
    onProgress?.(i++ / Math.max(1, project.media.length), entry.name);
    const rt = { thumbs: [] };
    M.media.set(entry.id, rt);
    try {
      if (entry.kind === 'anim') {
        const embedded = entry.animo; // ancien montage : scène copiée dedans
        try {
          await hydrate(entry, rt, null);
        } catch (e) {
          if (!entry.path || embedded) throw e;
          const f = await findMoved(entry.path, projectPath);
          if (!f) throw e;
          entry.path = f.path;
          await hydrate(entry, rt, null, parseAnimo(f.bytes));
        }
        // ancien montage : on range la scène dans un fichier, le montage pointera vers lui
        if (embedded && isTauri && !entry.path) {
          try { entry.path = await storeCopy({ ...entry, name: entry.name.replace(/\.animo$/i, '') + '.animo' }, new Blob([JSON.stringify(embedded)])); } catch {}
        }
        continue;
      }
      if (entry.data) {
        await hydrate(entry, rt, { blob: await (await fetch(entry.data)).blob() });
        delete entry.data; // ne reste pas dans le projet (historique, copie de secours) : réintégré à l'enregistrement
        continue;
      }
      if (!entry.path || !isTauri) throw new Error('introuvable');
      try {
        // vidéo / son : rien n'est lu ici, le lecteur va chercher les morceaux sur le disque
        await hydrate(entry, rt, streamable(entry.name) ? {} : { bytes: (await readPath(entry.path)).bytes });
      } catch {
        const f = await findMoved(entry.path, projectPath);
        if (!f) throw new Error('introuvable');
        entry.path = f.path;
        await hydrate(entry, rt, f.bytes ? { bytes: f.bytes } : {});
      }
    } catch {
      rt.missing = true;
    }
  }
}

/** Projet prêt à être écrit dans un fichier (dans le navigateur, les médias sans chemin sont intégrés) */
export async function serializeProject() {
  const p = structuredClone(M.project);
  let embedded = 0;
  for (const m of p.media) {
    delete m.data;
    delete m.animo;
    if (m.kind === 'anim') {
      // scène sans fichier (navigateur, ou copie impossible) : on l'intègre au fichier du montage
      if (!m.path) m.animo = M.media.get(m.id)?.doc?.serialize();
      continue;
    }
    if (m.path) continue;
    const rt = M.media.get(m.id);
    if (rt?.blob && embedded + rt.blob.size < 60e6 && m.kind !== 'anim') {
      m.data = await bytesToDataURL(await mediaBytes(rt), MIME[ext(m.name)] || 'application/octet-stream');
      embedded += rt.blob.size;
    }
  }
  return p;
}

/** Octets d'un média, relus à la demande (copie temporaire : ne pas les garder) */
export async function mediaBytes(rt) {
  if (rt?.blob) return new Uint8Array(await rt.blob.arrayBuffer());
  if (rt?.url) return readRange(rt.url, 0, await urlSize(rt.url));
  return null;
}
/** Le média a-t-il un contenu lisible (Blob ou fichier sur le disque) ? */
export const hasData = (rt) => !!(rt && !rt.missing && (rt.blob || rt.url));
// Fichiers sur le disque (adresse « asset » de Tauri) : Tauri n'envoie jamais plus d'1 Mo par demande, et une demande
// SANS morceau lui fait charger tout le fichier en mémoire (des centaines de Mo, copiés plusieurs fois) : avec un film
// de plusieurs minutes, c'est ce qui faisait tomber le moteur d'affichage. On ne lit donc que par morceaux d'1 Mo au plus.
const CHUNK = 1000 * 1024;
const chunkFor = (url) => (/^http:\/\/127\.0\.0\.1:/.test(url) ? 4 * 1024 * 1024 : CHUNK); // serveur local : plus gros morceaux
/** Taille d'un fichier servi par adresse, sans le lire */
export async function urlSize(url) {
  try {
    const h = await fetch(url, { method: 'HEAD' });
    const n = +h.headers.get('content-length');
    if (n > 0) return n;
  } catch {}
  const r = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  r.body?.cancel?.();
  const m = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || '');
  if (m) return +m[1];
  throw new Error('taille du fichier inconnue');
}
/** Octets [start, end[ d'un fichier servi par adresse, demandés par morceaux d'1 Mo au plus */
export async function readRange(url, start, end) {
  const out = new Uint8Array(end - start);
  let pos = start;
  while (pos < end) {
    const r = await fetch(url, { headers: { Range: `bytes=${pos}-${Math.min(end, pos + chunkFor(url)) - 1}` } });
    if (!r.ok) throw new Error(`lecture du fichier impossible (${r.status})`);
    const b = new Uint8Array(await r.arrayBuffer());
    if (!b.length) throw new Error('lecture du fichier interrompue');
    const take = Math.min(b.length, end - pos);
    out.set(b.subarray(0, take), pos - start);
    pos += take;
  }
  return out;
}
/** Source pour la bibliothèque vidéo (lecture par morceaux, jamais le fichier entier) */
export function mediaSource(B, rt) {
  if (rt.blob) return new B.BlobSource(rt.blob);
  let size = null;
  return new B.CustomSource({
    getSize: async () => (size ??= await urlSize(rt.url)),
    read: (start, end) => readRange(rt.url, start, end),
    maxCacheSize: 32 * 1024 * 1024,
    prefetchProfile: 'fileSystem',
  });
}

export const isMissing = (id) => !!M.media.get(id)?.missing;
export const runtime = (id) => M.media.get(id);
export { mediaById };
export const parseAnimo = (bytes) => parseLooseJSON(new TextDecoder().decode(bytes));
