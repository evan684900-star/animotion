// Copie de secours automatique + récupération après plantage + avertissement à la fermeture
import { app, on, refreshUI, hooks, montageOpen } from './state.js';
import { isTauri } from './platform.js';
import { Doc } from './doc.js';
import { modal, toast } from './dialogs.js';
import { escapeHtml } from './util.js';
import { setDoc, saveProject } from './actions.js';
import { isDrawing } from './tools.js';

const T = window.__TAURI__;
const LS_DATA = 'animotion.secours.data', LS_META = 'animotion.secours.meta';

// ---------------------------------------------------------- Stockage (appli : disque, navigateur : localStorage)
async function writeStore(bytes, meta) {
  if (isTauri) return T.core.invoke('recovery_write', bytes, { headers: { 'x-meta': encodeURIComponent(JSON.stringify(meta)) } });
  try {
    localStorage.setItem(LS_DATA, new TextDecoder().decode(bytes));
    localStorage.setItem(LS_META, JSON.stringify(meta));
  } catch {} // projet trop gros pour le navigateur : tant pis, c'est seulement le mode test
}
async function readMeta() {
  try {
    const m = isTauri ? await T.core.invoke('recovery_meta') : localStorage.getItem(LS_META);
    return m ? JSON.parse(m) : null;
  } catch {
    return null;
  }
}
async function readData() {
  if (isTauri) return new TextDecoder().decode(new Uint8Array(await T.core.invoke('recovery_read')));
  return localStorage.getItem(LS_DATA);
}
export async function clearRecovery() {
  clearTimeout(timer);
  timer = null;
  firstChange = 0;
  app.lastBackup = null;
  try {
    if (isTauri) await T.core.invoke('recovery_clear');
    else {
      localStorage.removeItem(LS_DATA);
      localStorage.removeItem(LS_META);
    }
  } catch {}
}

// ---------------------------------------------------------- Sauvegarde de secours
let timer = null, firstChange = 0, writing = false, backups = 0, pngCache = new WeakMap();
// le projet actif : le montage s'il est ouvert, sinon le dessin
const isDirty = () => (montageOpen() ? hooks.montage.dirty() : !!(app.doc && app.dirty));
const activeName = () => (montageOpen() ? hooks.montage.name() : app.fileName);
const saveActive = () => (montageOpen() ? hooks.montage.save() : saveProject());
const DELAY = 4000, MAX_WAIT = 30000;

export async function backupNow() {
  clearTimeout(timer);
  timer = null;
  firstChange = 0;
  if (!isDirty() || writing) return;
  // seulement après une action terminée : jamais en plein geste, ni pendant qu'une sélection est soulevée
  // (la sauvegarde ne pose plus la sélection à ta place : elle attend que tu l'aies posée)
  if (!montageOpen() && (isDrawing() || app.floating)) {
    timer = setTimeout(backupNow, 1500);
    return;
  }
  writing = true;
  try {
    if (montageOpen()) {
      const m = hooks.montage, info = m.info();
      await writeStore(new TextEncoder().encode(JSON.stringify(m.snapshot())), {
        fileName: m.name(), filePath: m.path(), mode: 'montage', width: info.width, height: info.height, clips: info.clips, time: Date.now(),
      });
    } else {
      // les images déjà encodées sont reprises ; tout est réencodé de temps en temps par sécurité
      if (++backups % 20 === 0 || pngCache.doc !== app.doc) pngCache = Object.assign(new WeakMap(), { doc: app.doc });
      const doc = app.doc, data = await doc.serializeAsync(pngCache);
      if (doc !== app.doc) return; // projet changé pendant l'encodage
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      await writeStore(bytes, {
        fileName: app.fileName, filePath: app.filePath, mode: app.mode,
        width: app.doc.width, height: app.doc.height, frames: app.doc.frames.length, time: Date.now(),
      });
    }
    app.lastBackup = new Date();
    refreshUI();
  } catch (e) {
    console.error('Copie de secours impossible', e);
  } finally {
    writing = false;
  }
}

// Après chaque modification : copie 4 s après la dernière action, et au moins toutes les 30 s si on dessine sans arrêt
function schedule() {
  if (!isDirty()) return;
  const now = Date.now();
  if (!firstChange) firstChange = now;
  clearTimeout(timer);
  const wait = Math.max(0, Math.min(DELAY, firstChange + MAX_WAIT - now));
  timer = setTimeout(backupNow, wait);
}

// ---------------------------------------------------------- Récupération au démarrage
function ago(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'il y a quelques secondes';
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return 'le ' + new Date(t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

// La fenêtre a-t-elle été rechargée après un plantage du moteur d'affichage ?
// sessionStorage survit à un rechargement de la même fenêtre, mais pas à un vrai redémarrage de l'appli.
let crashed = false;
try {
  crashed = sessionStorage.getItem('animotion.running') === '1';
  sessionStorage.setItem('animotion.running', '1');
} catch {}
export const restartedAfterCrash = () => crashed;

/** Renvoie true si un dessin a été récupéré */
export async function checkRecovery() {
  const meta = await readMeta();
  if (!meta) {
    if (crashed) {
      await modal({
        title: 'Animotion a redémarré',
        content: '<p>Animotion a planté et vient de redémarrer tout seul. Malheureusement, aucune copie de secours récente n’a été trouvée : le travail fait depuis le dernier enregistrement est perdu.</p><p>Astuce : <b>Ctrl+S</b> régulièrement, surtout avant d’importer de grosses vidéos.</p>',
        buttons: [{ label: 'OK', value: true, primary: true }],
      });
    }
    return false;
  }
  const isMontage = meta.mode === 'montage';
  const what = isMontage
    ? `Montage vidéo · ${meta.width} × ${meta.height} · ${meta.clips || 0} clip${meta.clips > 1 ? 's' : ''}`
    : `${meta.mode === 'pixel' ? 'Pixel art' : 'Dessin'} · ${meta.width} × ${meta.height} · ${meta.frames} frame${meta.frames > 1 ? 's' : ''}`;
  const choice = await modal({
    title: isMontage ? 'Montage récupéré' : 'Dessin récupéré',
    content: `<p>${crashed ? 'Animotion a planté et vient de redémarrer tout seul. Ton travail a été sauvé dans une copie de secours :' : 'Animotion ne s’est pas fermé correctement la dernière fois, mais une copie de secours a été retrouvée :'}</p>
      <div class="recover-card">
        <b>${escapeHtml(meta.fileName || 'Sans titre')}</b>
        <span>${what}</span>
        <span>Dernière copie ${ago(meta.time)}</span>
      </div>`,
    buttons: [
      { label: 'Supprimer la copie', value: 'drop', danger: true },
      { label: isMontage ? 'Récupérer mon montage' : 'Récupérer mon dessin', value: 'restore', primary: true },
    ],
  });
  if (choice === 'drop') {
    const sure = await modal({
      title: 'Supprimer la copie de secours ?',
      content: '<p>Le dessin récupéré sera perdu définitivement.</p>',
      buttons: [{ label: 'Annuler', value: false }, { label: 'Supprimer', value: true, danger: true }],
    });
    if (sure) await clearRecovery();
    else return checkRecovery();
    return false;
  }
  if (choice !== 'restore') return false; // fenêtre fermée : on garde la copie pour la prochaine fois
  try {
    if (isMontage) {
      const { openMontage } = await import('./montage/index.js');
      if (!(await openMontage(JSON.parse(await readData()), { path: meta.filePath, name: meta.fileName }))) return false;
      hooks.montage.setDirty(true);
      toast('Montage récupéré ! Pense à l’enregistrer (Ctrl+S)', 'ok', 5000);
      return true;
    }
    const doc = await Doc.load(JSON.parse(await readData()));
    setDoc(doc, { path: meta.filePath, name: meta.fileName });
    app.dirty = true; // pas encore enregistré dans le vrai fichier
    refreshUI();
    toast('Dessin récupéré ! Pense à l’enregistrer (Ctrl+S)', 'ok', 5000);
    return true;
  } catch (e) {
    toast('La copie de secours est illisible : ' + (e.message || e), 'error', 6000);
    return false;
  }
}

// ---------------------------------------------------------- Fermeture de la fenêtre
async function askBeforeClose() {
  return modal({
    title: 'Enregistrer avant de quitter ?',
    content: `<p>Le projet <b>${escapeHtml(activeName())}</b> a des modifications non enregistrées.</p>`,
    buttons: [
      { label: 'Annuler', value: null },
      { label: 'Ne pas enregistrer', value: 'discard', danger: true },
      { label: 'Enregistrer', value: 'save', primary: true },
    ],
  });
}

export function initRecovery() {
  on('changed', schedule);
  // une copie quand on quitte la fenêtre des yeux (alt-tab…), au cas où
  window.addEventListener('blur', () => isDirty() && backupNow());

  if (isTauri) {
    const w = T.window.getCurrentWindow();
    // fermeture : une mise à jour automatique en attente s'installe à ce moment-là (sans relancer l'appli)
    const quit = async () => {
      const U = await import('./update.js');
      if (!(await U.installOnClose())) await w.destroy();
    };
    w.onCloseRequested(async (event) => {
      // « reçu » tout de suite : sans cette réponse, la partie Windows comprend que l'interface est figée et ferme quand même
      T.core.invoke('close_ack').catch(() => {});
      const U = await import('./update.js');
      if (!isDirty()) {
        await clearRecovery();
        if (!(await U.autoUpdatePending())) return; // fermeture normale
        event.preventDefault();
        return quit();
      }
      event.preventDefault();
      const c = await askBeforeClose();
      if (c === 'save') {
        if (await saveActive()) await quit();
      } else if (c === 'discard') {
        await clearRecovery();
        await quit();
      }
    });
  } else {
    window.addEventListener('beforeunload', (e) => {
      if (isDirty()) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }
}
