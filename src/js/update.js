// Mises à jour automatiques depuis les releases GitHub
import { isTauri } from './platform.js';
import { modal, toast, progress } from './dialogs.js';
import { escapeHtml } from './util.js';
import { app, store } from './state.js';
import { saveProject } from './actions.js';
import { lang, onLangChange } from './i18n.js';

const REPO = 'evan684900-star/animotion';
const T = window.__TAURI__;

const parse = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

export async function currentVersion() {
  try {
    return isTauri ? await T.app.getVersion() : 'navigateur';
  } catch {
    return '?';
  }
}

/** silent = vérification au démarrage : ne dit rien s'il n'y a rien de neuf ou en cas d'erreur réseau */
export async function checkForUpdate(silent = false) {
  if (!isTauri) {
    if (!silent) toast('Les mises à jour automatiques fonctionnent dans l’appli Windows');
    return;
  }
  let rel;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('GitHub a répondu ' + r.status);
    rel = await r.json();
  } catch (e) {
    if (!silent) toast('Impossible de vérifier les mises à jour : ' + e.message, 'error', 5000);
    return;
  }
  const cur = await currentVersion();
  const latest = rel.tag_name;
  const asset = (rel.assets || []).find((a) => a.name === 'Animotion.exe');
  if (!asset || !newer(latest, cur)) {
    if (!silent) toast(`Tu as déjà la dernière version (${cur})`, 'ok');
    return;
  }
  // vérification discrète : un point bleu sur « Aide » au lieu d'une fenêtre qui interrompt
  if (silent) {
    pendingAsset = { url: asset.browser_download_url, version: latest.replace(/^v/, '') };
    showUpdateDot(latest.replace(/^v/, ''));
    // mises à jour automatiques : tout de suite si on n'a encore rien ouvert, sinon à la fermeture
    if (autoUpdateOn() && safeMoment()) await installNow(true);
    return;
  }
  const choice = await modal({
    title: 'Mise à jour disponible',
    content: `<p>La version <b>${escapeHtml(latest.replace(/^v/, ''))}</b> est disponible (tu as la ${escapeHtml(cur)}).</p>
      <p class="muted">Animotion va télécharger la nouvelle version (${(asset.size / 1e6).toFixed(1)} Mo), se fermer puis se relancer tout seul.${app.dirty ? ' Ton projet en cours sera d’abord enregistré.' : ''}</p>`,
    buttons: [
      { label: 'Plus tard', value: false },
      { label: 'Installer maintenant', value: true, primary: true },
    ],
  });
  if (!choice) return;
  if (app.doc && app.dirty && !(await saveProject())) return toast('Mise à jour annulée : projet non enregistré', 'warn');
  const pr = progress('Mise à jour d’Animotion');
  pr.set(0.3, 'Téléchargement de la nouvelle version…');
  try {
    await T.core.invoke('install_update', { url: asset.browser_download_url, version: latest.replace(/^v/, '') });
    pr.set(1, 'Redémarrage…');
  } catch (e) {
    pr.close();
    toast('La mise à jour a échoué : ' + e, 'error', 6000);
  }
}

// ---------------------------------------------------------- mises à jour automatiques
// Elles ne s'installent JAMAIS pendant qu'on travaille : seulement au démarrage (écran d'accueil, rien d'ouvert)
// ou à la fermeture de l'appli (sans la relancer).
let pendingAsset = null; // { url, version } de la mise à jour trouvée
export const autoUpdateOn = () => store('autoUpdate') === true;
export function setAutoUpdate(on) {
  store('autoUpdate', !!on);
  if (bgOn) syncBackground(); // l'agent installe tout seul ou propose, selon ce choix
  toast(on ? 'Mises à jour automatiques activées : elles s’installeront au démarrage ou à la fermeture' : 'Mises à jour automatiques désactivées', 'ok', 4000);
}
/** Moment sans risque : écran d'accueil, aucun projet ni montage ouvert, aucune fenêtre */
function safeMoment() {
  const start = document.getElementById('startScreen');
  return !!start && !start.classList.contains('hidden') && !app.doc && !app.dirty && !document.body.classList.contains('montage-on') && !document.querySelector('.modal-overlay, .tour');
}
async function installNow(relaunch) {
  if (!pendingAsset) return false;
  const pr = progress(relaunch ? 'Mise à jour automatique' : 'Installation de la mise à jour');
  pr.set(0.3, relaunch ? `Animotion passe en version ${pendingAsset.version}…` : `Installation de la version ${pendingAsset.version} avant de fermer…`);
  try {
    await T.core.invoke('install_update', { url: pendingAsset.url, version: pendingAsset.version, relaunch });
    pr.set(1, relaunch ? 'Redémarrage…' : 'Fermeture…');
    return true;
  } catch (e) {
    pr.close();
    if (relaunch) toast('La mise à jour automatique a échoué : ' + e, 'error', 6000);
    return false;
  }
}
/** Mise à jour à installer à la fermeture : automatiques, ou « Installer » cliqué sur la notification pendant que l'appli était ouverte */
export async function autoUpdatePending() {
  if (!isTauri || !pendingAsset) return false;
  if (autoUpdateOn()) return true;
  try {
    return !!(await T.core.invoke('background_status')).demande;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------- agent en arrière-plan (Windows, sans fenêtre)
// Il vérifie les mises à jour même quand Animotion est fermé et envoie une notification « Installer / Plus tard ».
let bgOn = false;
export const backgroundOn = () => bgOn;
/** Envoie les réglages à l'agent (activé, langue des notifications, mises à jour automatiques) */
async function syncBackground(enabled = bgOn) {
  if (!isTauri) return;
  bgOn = enabled;
  try { await T.core.invoke('background_set', { enabled, lang, auto: autoUpdateOn() }); } catch {}
}
export async function setBackground(on) {
  await syncBackground(!!on);
  toast(on ? 'Notifications de mise à jour activées, même quand Animotion est fermé' : 'Plus de vérification en arrière-plan', 'ok', 4000);
}
/** Au démarrage : état de l'agent, puis question une seule fois */
export async function initBackground() {
  if (!isTauri) return;
  try { bgOn = !!(await T.core.invoke('background_status')).enabled; } catch {}
  onLangChange(() => bgOn && syncBackground()); // les notifications suivent la langue de l'appli
  if (store('askedBackground')) return bgOn && syncBackground();
  const yes = await modal({
    title: 'Être prévenu des mises à jour ?',
    content: `<p>Animotion peut vérifier les mises à jour <b>même quand il est fermé</b>, et t’envoyer une notification Windows avec deux boutons : <b>Installer</b> ou <b>Plus tard</b>.</p>
      <p class="muted">Un tout petit programme sans fenêtre se lance avec Windows (quelques Mo de mémoire) et regarde toutes les 3 heures. Tu pourras le couper dans Aide › Mises à jour.</p>`,
    buttons: [
      { label: 'Non merci', value: false },
      { label: 'Oui, préviens-moi', value: true, primary: true },
    ],
  });
  store('askedBackground', true);
  if (yes === true) await setBackground(true);
}
/** À la fermeture : installe la mise à jour en attente (renvoie true si l'appli va se fermer toute seule) */
export async function installOnClose() {
  if (!(await autoUpdatePending())) return false;
  try { await T.core.invoke('background_clear_request'); } catch {}
  return installNow(false);
}
/** Une seule fois : demander si on veut les mises à jour automatiques */
export async function askAutoUpdate() {
  if (!isTauri || store('autoUpdate') !== null) return;
  const yes = await modal({
    title: 'Mises à jour automatiques ?',
    content: `<p>Animotion peut installer ses mises à jour <b>tout seul</b>, sans que tu aies à cliquer sur « Installer ».</p>
      <p class="muted">Elles ne s’installeront jamais pendant que tu travailles : seulement au démarrage, avant d’ouvrir un projet, ou quand tu fermes l’appli. Tu pourras changer d’avis dans Aide › Mises à jour.</p>`,
    buttons: [
      { label: 'Non, je préfère choisir', value: false },
      { label: 'Oui, automatiquement', value: true, primary: true },
    ],
  });
  if (yes === true || yes === false) setAutoUpdate(yes);
}

// ---------------------------------------------------------- compte rendu de la dernière installation
/** Au démarrage : si une mise à jour avait été lancée mais que la version n'a pas changé, on explique pourquoi */
export async function checkUpdateResult() {
  if (!isTauri) return;
  let r;
  try {
    r = await T.core.invoke('update_report');
  } catch {
    return;
  }
  if (!r?.target) return;
  const cur = await currentVersion();
  if (!newer(r.target, cur)) return; // tout s'est bien passé : les nouveautés s'affichent à part
  const log = String(r.log || '').trim() || '(aucun détail enregistré)';
  await modal({
    title: 'La mise à jour n’a pas été installée',
    wide: true,
    content: `<p>Animotion devait passer en version <b>${escapeHtml(r.target)}</b>, mais tu es toujours en <b>${escapeHtml(cur)}</b>.</p>
      <p>Voici ce qui s’est passé (<b>envoie-moi ce texte</b>) :</p>
      <pre class="upd-log">${escapeHtml(log)}</pre>
      <p class="muted">En attendant, tu peux remplacer le fichier à la main : télécharge <b>Animotion.exe</b> sur github.com/${REPO}/releases/latest, ferme Animotion, puis copie-le à la place de l’ancien.</p>`,
    buttons: [{ label: 'OK', value: true, primary: true }],
  });
}

// ---------------------------------------------------------- point bleu « mise à jour disponible »
export let pendingUpdate = null;
/** Ajoute le point bleu (et sa bulle au survol) sur l'onglet Aide et dans le mode Montage */
export function showUpdateDot(version = pendingUpdate) {
  if (!version) return;
  pendingUpdate = version;
  // écran d'accueil (il recouvre les onglets) : un bouton visible tout de suite
  const start = document.querySelector('#startScreen .start-head');
  if (start && !start.querySelector('.upd-start')) {
    const b = document.createElement('button');
    b.className = 'upd-start';
    b.innerHTML = `<span class="upd-dot-inline"></span>Mise à jour disponible : <b>v${escapeHtml(version)}</b> — cliquer pour installer`;
    b.onclick = () => checkForUpdate(false);
    start.appendChild(b);
  }
  const targets = [document.querySelector('#tabbar .tab[data-tab="aide"]'), document.querySelector('#montage .mt-keys')].filter(Boolean);
  for (const t of targets) {
    if (t.querySelector('.upd-dot')) continue;
    t.classList.add('has-update');
    const dot = document.createElement('span');
    dot.className = 'upd-dot';
    const bubble = document.createElement('span');
    bubble.className = 'upd-bubble';
    bubble.innerHTML = `<span>Mise à jour disponible <b>v${escapeHtml(version)}</b></span><em>Clique pour l’installer</em>`;
    bubble.onclick = (e) => {
      e.stopPropagation();
      checkForUpdate(false);
    };
    t.append(dot, bubble);
  }
}
/** Vérification discrète au démarrage, puis toutes les 30 minutes */
export function watchUpdates() {
  checkForUpdate(true);
  setInterval(() => !pendingUpdate && checkForUpdate(true), 30 * 60 * 1000);
}

// ---------------------------------------------------------- « Quoi de neuf ? » après une mise à jour
// Ce qui concerne Claude (options cachées du mode développeur) n'apparaît pas dans le devlog
const HIDDEN = /claude|\bmcp\b|animate_code|app_health|job_status|montage_export/i;
/** Retire des notes les passages sur Claude : une section entière si son titre en parle, sinon les lignes concernées */
export function publicNotes(md) {
  const keep = [];
  let skip = false;
  for (const raw of String(md || '').split(/\r?\n/)) {
    if (raw.trim().startsWith('### ')) skip = HIDDEN.test(raw);
    if (skip || HIDDEN.test(raw)) continue;
    keep.push(raw);
  }
  const text = keep.join('\n').trim();
  return text || (lang === 'en' ? 'Small improvements and fixes.' : 'Petites améliorations et corrections.');
}

/**
 * Notes dans la langue de l'appli. Chaque note est écrite en français, puis en anglais après une ligne « EN: titre » :
 *   ### Titre français      ← section
 *   - point en français
 *   EN: English title
 *   - point in English
 * Sans partie anglaise (anciennes notes), le français est gardé.
 */
export function localizeNotes(md, l = lang) {
  const out = [];
  let fr = [], en = null;
  const flush = () => {
    if (l === 'en' && en) out.push(...en);
    else out.push(...fr);
    fr = [];
    en = null;
  };
  for (const raw of String(md || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('### ')) { flush(); fr.push(raw); continue; }
    const m = /^EN:\s*(.+)$/.exec(line);
    if (m) { en = ['### ' + m[1]]; continue; }
    (en || fr).push(raw);
  }
  flush();
  return out.join('\n').trim();
}

function notesToHtml(md) {
  const out = [];
  let list = false;
  const text = publicNotes(md);
  for (const raw of (localizeNotes(text) || text).split(/\r?\n/)) {
    const line = raw.trim();
    const close = () => list && (out.push('</ul>'), (list = false));
    if (!line) { close(); continue; }
    if (line.startsWith('### ')) { close(); out.push(`<h4>${escapeHtml(line.slice(4))}</h4>`); }
    else if (/^[-*] /.test(line)) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${escapeHtml(line.slice(2))}</li>`); }
    else { close(); out.push(`<p>${escapeHtml(line)}</p>`); }
  }
  if (list) out.push('</ul>');
  return out.join('');
}

/** À lancer au démarrage : si la version a changé depuis le dernier lancement, affiche les nouveautés. */
export async function showWhatsNew() {
  if (!isTauri) return false;
  const cur = await currentVersion();
  let last = store('lastVersion');
  store('lastVersion', cur);
  // Pas de version mémorisée mais tutoriel déjà vu : on vient d'une version d'avant les notes → on montre l'actuelle
  const unknownPrev = !last && store('tutoDone');
  if (unknownPrev) last = '0';
  if (!last || last === cur || !newer(cur, last)) return false;
  let releases = [];
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, { headers: { Accept: 'application/vnd.github+json' } });
    if (r.ok) releases = await r.json();
  } catch {}
  // toutes les versions manquées : plus récentes que l'ancienne, jusqu'à l'actuelle
  const missed = releases
    .filter((r) => /^v\d/.test(r.tag_name) && newer(r.tag_name, last) && !newer(r.tag_name, cur))
    .sort((a, b) => (newer(a.tag_name, b.tag_name) ? -1 : 1))
    .slice(0, unknownPrev ? 1 : 10);
  const body = missed.length
    ? missed.map((r) => `<div class="wn-version"><span class="wn-tag">${escapeHtml(r.tag_name.replace(/^v/, ''))}</span>${notesToHtml(r.body)}</div>`).join('')
    : `<p>${lang === 'en' ? 'Small improvements and fixes.' : 'Petites améliorations et corrections.'}</p>`;
  await modal({
    title: `Animotion a été mis à jour en ${cur}`,
    content: `<div class="whatsnew no-i18n">${body}</div>`,
    buttons: [{ label: 'Super, merci !', value: true, primary: true }],
  });
  return true;
}
