import { modal } from './dialogs.js';
import { el } from './util.js';
import { LOGO, icon } from './icons.js';
import { store, app } from './state.js';
import { currentVersion } from './update.js';
import { CLAUDE_PROMPT } from './claude-prompt.js';
import { openProjectText } from './actions.js';
import { toast } from './dialogs.js';

const SHORTCUTS = [
  ['Outils', [
    ['B', 'Crayon / Pinceau'], ['E', 'Gomme'], ['G', 'Remplissage'], ['I', 'Pipette'], ['L', 'Ligne'],
    ['V', 'Pointeur (sélection, poignées pour ajuster la zone)'], ['H', 'Main (déplacer la vue)'],
    ['R', 'Rectangle'], ['O', 'Ellipse'], ['M', 'Sélection'], ['Q', 'Lasso (sélection à main levée)'], ['D', 'Dégradé (pixel art)'], ['T', 'Texte'], ['W', 'Baguette magique (pixel art)'], ['Maj+T', 'Mode tuile (pixel art)'], ['X', 'Inverser les couleurs'], ['[ et ] (AZERTY : ^ et $)', 'Taille −/+'],
    ['Clic droit', 'Dessiner avec la couleur 2'], ['Alt + clic', 'Pipette temporaire'], ['1 à 9', 'Couleurs de la palette'],
  ]],
  ['Édition', [
    ['Ctrl+Z', 'Annuler'], ['Ctrl+Y / Ctrl+Maj+Z', 'Rétablir'], ['Ctrl+C / X / V', 'Copier / couper / coller'],
    ['Suppr', 'Supprimer la sélection'], ['Ctrl+A', 'Tout sélectionner'], ['Ctrl+D / Échap', 'Désélectionner'], ['Ctrl+Maj+D', 'Reprendre la dernière sélection'], ['Ctrl+Maj+I', 'Inverser la sélection'], ['Ctrl+J', 'Dupliquer la sélection'],
    ['Flèches', 'Décaler la sélection (Maj : ×10)'], ['Maj+H / Maj+V', 'Miroir horizontal / vertical'],
  ]],
  ['Animation', [
    ['Entrée', 'Lecture / pause'], [', et . (AZERTY : , et ;)', 'Frame précédente / suivante'], ['← →', 'Frame précédente / suivante (sans sélection)'],
    ['↑ ↓', 'Calque au-dessus / en dessous (sans sélection)'], ['N', 'Nouvelle frame'], ['Maj+N', 'Dupliquer la frame'], ['U', 'Pelure d’oignon'], ['Début / Fin', 'Première / dernière frame'], ['F2', 'Renommer le calque'], ['Alt + clic sur l’œil', 'Afficher seulement ce calque'], ['Glisser un numéro ou un calque', 'Changer l’ordre'],
  ]],
  ['Vue & fichiers', [
    ['Molette', 'Zoom'], ['Espace + glisser / clic molette', 'Se déplacer'], ['Ctrl+0', 'Ajuster à l’écran'], ['Ctrl+1', 'Zoom 100 %'],
    ['Ctrl+G', 'Grille'], ['Ctrl+R', 'Règles'], ['F11', 'Plein écran'], ['Ctrl+N / O / S', 'Nouveau / ouvrir / enregistrer'],
    ['Ctrl+Maj+S', 'Enregistrer sous'], ['Ctrl+E', 'Exporter (GIF, vidéo, PNG…)'], ['F1', 'Cette aide'], ['Ctrl+K', 'Commandes rapides : trouver une action'],
  ]],
];

export function showShortcuts() {
  const wrap = el('div', 'shortcuts');
  for (const [title, list] of SHORTCUTS) {
    const s = el('div', 'sc-col');
    s.innerHTML = `<h3>${title}</h3>` + list.map(([k, v]) => `<div class="sc-row"><kbd>${k}</kbd><span>${v}</span></div>`).join('');
    wrap.appendChild(s);
  }
  const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = el('input', 'sc-find');
  q.placeholder = 'Chercher un raccourci…';
  q.oninput = () => {
    const words = plain(q.value).split(/\s+/).filter(Boolean);
    for (const col of wrap.querySelectorAll('.sc-col')) {
      let n = 0;
      for (const r of col.querySelectorAll('.sc-row')) { const ok = words.every((w) => plain(r.textContent).includes(w)); r.hidden = !ok; if (ok) n++; }
      col.hidden = !n;
    }
  };
  const all = el('div');
  all.append(q, wrap);
  return modal({ title: 'Raccourcis clavier', content: all, wide: true, buttons: [{ label: 'Compris !', value: true, primary: true }] });
}

const STEPS = [
  ['Bienvenue dans Animotion', 'Ici tu peux animer en <b>dessin vectoriel</b> ou en <b>pixel art</b>. Toutes les commandes sont rangées dans les onglets en haut (Fichier, Accueil, Calques…), comme dans Word.'],
  ['Dessiner', 'Les outils sont à gauche et dans l’onglet <b>Accueil</b>. Le <b>clic droit</b> dessine avec la couleur 2. <b>Molette</b> pour zoomer, <b>Espace + glisser</b> pour te déplacer.'],
  ['Animer', 'La <b>timeline</b> en bas : chaque colonne est une frame, chaque ligne un calque. <b>N</b> ajoute une frame, <b>Entrée</b> lance la lecture, <b>U</b> active la pelure d’oignon pour voir les frames voisines en transparence.'],
  ['Exporter', 'Onglet <b>Rendu</b> : GIF animé, vidéo WebM/MP4, séquence PNG ou spritesheet. Et n’oublie pas <b>Ctrl+S</b> pour sauvegarder ton projet (.animo) !'],
];

/** Aide › Tutoriels : choisir la visite guidée d'un mode (ouvre le mode s'il ne l'est pas) */
export async function showTutorial() {
  const pick = el('div', 'tour-pick');
  const modes = [['pixel', 'pixel', 'Pixel art', 'Sprites et animations pixel par pixel'], ['vector', 'brush', 'Dessin', 'Traits lisses, dessin animé'], ['montage', 'clap', 'Montage vidéo', 'Vidéos, musique, textes, effets']];
  let chosen = null, closeIt = null;
  for (const [id, ic, label, desc] of modes) {
    const b = el('button', null, `${icon(ic, 30, 1.5)}<b>${label}</b><span>${desc}</span>`);
    b.onclick = () => { chosen = id; closeIt?.(); };
    pick.appendChild(b);
  }
  await modal({ title: 'Tutoriels', content: pick, wide: true, buttons: [{ label: 'Fermer', value: null }], onOpen: (_, c) => (closeIt = () => c(null)) });
  store('tutoDone', true);
  if (!chosen) return;
  const { startTour } = await import('./tour.js');
  const montage = await import('./montage/index.js');
  if (chosen === 'montage') {
    if (!montage.isMontageOpen() && !(await montage.openMontage(null, { width: 1920, height: 1080, fps: 30 }))) return;
  } else if (montage.isMontageOpen() || app.doc?.mode !== chosen) {
    // on ouvre un projet vierge du bon mode pour la visite
    const A = await import('./actions.js');
    const { Doc } = await import('./doc.js');
    if (app.doc && app.dirty && !(await A.confirmLoseChanges())) return;
    A.setDoc(chosen === 'pixel' ? Doc.create('pixel', 32, 32, 12) : Doc.create('vector', 1280, 720, 12), { name: 'Sans titre' });
  }
  setTimeout(() => startTour(chosen), 250);
}

export async function showAbout() {
  const v = await currentVersion();
  return modal({
    title: 'À propos',
    content: `<div class="about"><div class="about-logo">${LOGO}</div><div><h2>Animotion</h2><p>Version ${v}</p><p>Logiciel d’animation dessin & pixel art, en noir et bleu. Fait avec amour et Tauri.</p></div></div>`,
    buttons: [{ label: 'Fermer', value: true, primary: true }],
  });
}

// ---------------------------------------------------------- Créer une animation avec Claude
export function showClaudeHelp() {
  const box = el('div', 'claude-help');
  box.innerHTML = `
    <ol class="steps">
      <li><b>Copie le message</b> ci-dessous : il explique le format .animo à Claude.</li>
      <li><b>Colle-le dans Claude</b> et remplace <code>[décris ici ton animation…]</code> par ce que tu veux.</li>
      <li><b>Colle la réponse de Claude</b> dans la case du bas, puis « Ouvrir l’animation ».</li>
    </ol>
    <div class="ch-row"><b>1. Message pour Claude</b><button class="btn ch-copy">Copier le message</button></div>
    <textarea class="ch-prompt" readonly></textarea>
    <div class="ch-row"><b>3. Réponse de Claude</b><span class="muted">(tu peux aussi l’enregistrer en .animo et l’ouvrir avec Fichier › Ouvrir)</span></div>
    <textarea class="ch-answer" placeholder="Colle ici le JSON renvoyé par Claude…"></textarea>
    <p class="ch-error"></p>`;
  const prompt = box.querySelector('.ch-prompt');
  prompt.value = CLAUDE_PROMPT;
  box.querySelector('.ch-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(CLAUDE_PROMPT);
      toast('Message copié : colle-le dans Claude !', 'ok');
    } catch {
      prompt.focus();
      prompt.select();
      document.execCommand('copy');
      toast('Message sélectionné : fais Ctrl+C si besoin', 'info');
    }
  };
  return modal({
    title: 'Créer une animation avec Claude',
    content: box,
    wide: true,
    buttons: [
      { label: 'Fermer', value: null },
      {
        label: 'Ouvrir l’animation',
        primary: true,
        value: (b) => b.querySelector('.ch-answer').value,
      },
    ],
  }).then(async (text) => {
    if (!text || !text.trim()) return;
    const err = await openProjectText(text);
    if (err) {
      toast('La réponse de Claude n’est pas un projet valide : ' + err, 'error', 7000);
      showClaudeHelpWith(text, err);
    }
  });
}

// rouvre la fenêtre en gardant le texte collé et en affichant l'erreur
function showClaudeHelpWith(text, err) {
  setTimeout(() => {
    showClaudeHelp();
    setTimeout(() => {
      const a = document.querySelector('.ch-answer');
      const e = document.querySelector('.ch-error');
      if (a) a.value = text;
      if (e) e.textContent = err + ' — tu peux demander à Claude de corriger son JSON.';
    }, 50);
  }, 50);
}
