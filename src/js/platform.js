// Couche d'abstraction : dans l'appli Tauri on utilise les vraies boîtes de dialogue Windows,
// dans un navigateur (tests) on retombe sur téléchargement / <input type=file>.
import { baseName } from './util.js';
import { tr } from './i18n.js';
// noms des types de fichiers dans les fenêtres Windows (Ouvrir / Enregistrer), dans la langue de l'interface
const trFilters = (filters) => filters?.map((f) => ({ ...f, name: tr(f.name) }));

const T = window.__TAURI__;
export const isTauri = !!(T && T.core);

/**
 * Note une activité importante (import, export, ouverture…) ou une erreur dans le carnet de santé de l'appli.
 * Si l'appli plante, Claude saura ce qui se passait juste avant (outil app_health).
 */
export function logActivity(text, kind = 'action') {
  if (!isTauri) return;
  const mem = performance.memory?.usedJSHeapSize;
  const t = mem ? `${text} [mémoire JS ${Math.round(mem / 1048576)} Mo]` : text;
  T.core.invoke('app_activity', { text: t, kind }).catch(() => {});
}

// ---------------------------------------------------------- mode portable (clé USB, disque externe)
/** { root, created } quand Animotion tourne hors du disque de Windows, sinon null */
export let portable = null;
export const portableReady = isTauri
  ? T.core.invoke('portable_info').then((p) => (portable = p || null)).catch(() => null)
  : Promise.resolve(null);
const sep = (p) => (p.includes('\\') ? '\\' : '/');
export const joinPath = (a, ...parts) => parts.reduce((acc, x) => acc.replace(/[\\/]+$/, '') + sep(a) + x, a);
/** Dossier du mode portable : 'Projets', 'Exports', 'Médias du montage' ou 'Secours' */
export const portableDir = (name) => (portable ? joinPath(portable.root, name) : null);
const folderFor = (name) => (/\.animo$/i.test(name) ? 'Projets' : 'Exports');

/** Appli : demande où enregistrer (sans rien écrire). Renvoie le chemin, ou null si annulé. */
export async function pickSavePath(defaultName, filters, existingPath = null) {
  if (!isTauri) return null;
  await portableReady;
  const defaultPath = portable ? joinPath(portableDir(folderFor(defaultName)), defaultName) : defaultName;
  return existingPath || (await T.dialog.save({ defaultPath, filters: trFilters(filters) })) || null;
}
/** Appli : écrit des octets à une position du fichier (truncate : repart d'un fichier vide) */
export async function writeAt(path, bytes, offset, truncate = false) {
  if (truncate) await T.core.invoke('write_file', new Uint8Array(0), { headers: { 'x-path': encodeURIComponent(path) } });
  if (bytes.length) await T.core.invoke('write_file', bytes, { headers: { 'x-path': encodeURIComponent(path), 'x-offset': String(offset) } });
}

export async function saveFile(bytes, defaultName, filters, existingPath = null) {
  if (isTauri) {
    await portableReady;
    const defaultPath = portable ? joinPath(portableDir(folderFor(defaultName)), defaultName) : defaultName;
    const path = existingPath || (await T.dialog.save({ defaultPath, filters: trFilters(filters) }));
    if (!path) return null;
    await T.core.invoke('write_file', bytes, { headers: { 'x-path': encodeURIComponent(path) } });
    return path;
  }
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement('a');
  a.href = url;
  a.download = defaultName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return defaultName;
}

export async function readPath(path) {
  if (!isTauri) {
    // version navigateur (et tests) : on lit l'adresse
    const r = await fetch(path);
    if (!r.ok) throw new Error(`${r.status} ${path}`);
    return { path, name: baseName(path), bytes: new Uint8Array(await r.arrayBuffer()) };
  }
  const buf = await T.core.invoke('read_file', { path });
  return { path, name: baseName(path), bytes: new Uint8Array(buf) };
}

export async function openFile(filters) {
  if (isTauri) {
    await portableReady;
    const path = await T.dialog.open({ multiple: false, directory: false, filters: trFilters(filters), ...(portable ? { defaultPath: portableDir('Projets') } : {}) });
    if (!path) return null;
    return readPath(Array.isArray(path) ? path[0] : path);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filters.flatMap((f) => f.extensions.map((e) => '.' + e)).join(',');
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return resolve(null);
      resolve({ path: null, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    };
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

/** Adresse pour lire un fichier du disque morceau par morceau (vidéo, son) sans le charger en mémoire */
// Vidéos et sons du disque : lus par le petit serveur local de l'appli (comme un vrai site web, morceau par morceau).
// L'adresse interne « asset » de Tauri ne sert plus qu'en secours : sous Windows, chaque morceau lu par elle restait en
// mémoire dans le moteur d'affichage, qui finissait par tomber avec un gros film.
let mediaBase = null;
export const mediaReady = isTauri ? T.core.invoke('media_base').then((b) => (mediaBase = b || null)).catch(() => null) : Promise.resolve(null);
/** Adresse interne de Tauri (secours si le serveur local ne répond pas) */
export const assetUrl = (path) => (isTauri && path ? T.core.convertFileSrc(path) : null);
export const fileUrl = (path) => (isTauri && path ? (mediaBase ? `${mediaBase}&p=${encodeURIComponent(path)}` : T.core.convertFileSrc(path)) : null);

/** Écrit un gros Blob sur le disque par morceaux de 16 Mo (jamais tout en mémoire d'un coup) */
export async function writeBlobToPath(blob, path) {
  const CH = 16 * 1024 * 1024;
  for (let at = 0; at < blob.size || at === 0; at += CH) {
    const part = new Uint8Array(await blob.slice(at, at + CH).arrayBuffer());
    await T.core.invoke('write_file', part, { headers: { 'x-path': encodeURIComponent(path), ...(at ? { 'x-append': '1' } : {}) } });
    if (!blob.size) break;
  }
}

/**
 * Ouvre plusieurs fichiers d'un coup. Renvoie [{ path, name, bytes }].
 * skipRead(nom) = true : le fichier n'est pas lu (bytes: null), on garde seulement son chemin (grosses vidéos)
 */
export async function openFiles(filters, { skipRead } = {}) {
  if (isTauri) {
    await portableReady;
    const paths = await T.dialog.open({ multiple: true, directory: false, filters: trFilters(filters), ...(portable ? { defaultPath: portable.root } : {}) });
    if (!paths) return [];
    const list = Array.isArray(paths) ? paths : [paths];
    const out = [];
    for (const p of list) out.push(skipRead?.(baseName(p)) ? { path: p, name: baseName(p), bytes: null } : await readPath(p));
    return out;
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = filters.flatMap((f) => f.extensions.map((e) => '.' + e)).join(',');
    input.onchange = async () => {
      const out = [];
      // un fichier choisi est déjà un Blob lu depuis le disque à la demande : pas besoin de le copier en mémoire
      for (const f of input.files) out.push(skipRead?.(f.name) ? { path: null, name: f.name, bytes: null, blob: f } : { path: null, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      resolve(out);
    };
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

export async function setWindowTitle(t) {
  t = tr(t);
  document.title = t;
  if (isTauri) {
    try {
      await T.window.getCurrentWindow().setTitle(t);
    } catch {}
  }
}

export async function toggleFullscreen() {
  if (isTauri) {
    try {
      const w = T.window.getCurrentWindow();
      await w.setFullscreen(!(await w.isFullscreen()));
      return;
    } catch {}
  }
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}
