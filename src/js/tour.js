// Visites guidées : un tutoriel par mode (pixel art, dessin, montage).
// Chaque étape met en lumière la vraie zone de l'écran avec une bulle d'explication à côté.
// Lancées automatiquement la première fois qu'on entre dans un mode, et à tout moment depuis Aide › Tutoriels.
// Les textes sont écrits dans les deux langues (la bulle n'est pas passée par la couche de traduction).
import { el } from './util.js';
import { lang } from './i18n.js';
import { store } from './state.js';

const tab = (id) => () => document.querySelector(`#tabbar .tab[data-tab="${id}"]`)?.click();

// [sélecteur (null = au centre), titre FR, texte FR, titre EN, texte EN, action avant l'étape]
const TOURS = {
  pixel: [
    [null, 'Bienvenue en pixel art', 'Ici, chaque clic pose un vrai pixel sur une grille. On fait le tour de l’écran en une minute ?',
      'Welcome to pixel art', 'Here, every click places a real pixel on a grid. Shall we take a one-minute tour of the screen?'],
    ['#toolbar', 'Les outils', 'Crayon <b>B</b>, Gomme <b>E</b>, Remplissage <b>G</b>, Pipette <b>I</b>, Ligne, Rectangle, Ellipse, Sélection <b>M</b> et Baguette magique <b>W</b>. Survole un outil pour voir son nom.',
      'Tools', 'Pencil <b>B</b>, Eraser <b>E</b>, Fill <b>G</b>, Eyedropper <b>I</b>, Line, Rectangle, Ellipse, Selection <b>M</b> and Magic wand <b>W</b>. Hover a tool to see its name.'],
    ['#ribbonBody', 'Le ruban', 'Comme dans Word : chaque onglet du haut regroupe ses commandes. <b>Accueil</b> pour dessiner et copier-coller, <b>Calques</b>, <b>Animation</b>, <b>Rendu</b> pour exporter…',
      'The ribbon', 'Just like in Word: each tab at the top groups its commands. <b>Home</b> to draw and copy-paste, <b>Layers</b>, <b>Animation</b>, <b>Render</b> to export…', tab('accueil')],
    ['#sidepanel', 'Couleurs et réglages', '<b>Clic gauche</b> sur une case = couleur 1, <b>clic droit</b> = couleur 2. Plus bas : la taille et la forme du crayon, la <b>symétrie</b> et le <b>pixel perfect</b> pour des traits nets.',
      'Colors and settings', '<b>Left click</b> a swatch = color 1, <b>right click</b> = color 2. Further down: pencil size and shape, <b>symmetry</b> and <b>pixel perfect</b> for clean strokes.'],
    ['#viewportWrap', 'La toile', 'Dessine ici. <b>Molette</b> pour zoomer, <b>Espace + glisser</b> pour te déplacer, <b>clic droit</b> pour dessiner en couleur 2, <b>Maj+clic</b> pour une ligne droite. Le clic droit sur une sélection ouvre plein d’options.',
      'The canvas', 'Draw here. <b>Wheel</b> to zoom, <b>Space + drag</b> to move around, <b>right click</b> to draw with color 2, <b>Shift+click</b> for a straight line. Right-clicking a selection opens lots of options.'],
    ['#timeline table.tl', 'Les calques', 'Chaque ligne est un calque : l’<b>œil</b> le masque, le <b>cadenas</b> le protège. La ligne <b>Tout</b> en haut sert à déplacer une zone sur tous les calques à la fois.',
      'Layers', 'Each row is a layer: the <b>eye</b> hides it, the <b>lock</b> protects it. The <b>All</b> row at the top moves an area on every layer at once.'],
    ['#timeline .tl-controls', 'Animer', 'Chaque colonne est une frame. <b>+</b> ajoute une frame (<b>N</b>), le bouton suivant la duplique (<b>Maj+N</b>), <b>Entrée</b> lance la lecture et <b>U</b> active la pelure d’oignon pour voir les frames voisines.',
      'Animate', 'Each column is a frame. <b>+</b> adds a frame (<b>N</b>), the next button duplicates it (<b>Shift+N</b>), <b>Enter</b> plays it and <b>U</b> turns on onion skin to see neighboring frames.'],
    ['#ribbonBody', 'Animer avec du code', 'Dans l’onglet <b>Animation</b>, « Animer en code » dessine tout seul du feu, de la pluie, des particules… à partir de quelques lignes (exemples inclus).',
      'Animate with code', 'In the <b>Animation</b> tab, “Animate with code” draws fire, rain, particles… on its own from a few lines of code (examples included).', tab('animation')],
    ['#ribbonBody', 'Les presets', 'Enregistre un perso, un objet ou un décor pour le réutiliser d’un clic. Sélectionne-le puis <b>clic droit › Enregistrer dans les presets</b>.',
      'Presets', 'Save a character, an object or a background to reuse it in one click. Select it then <b>right click › Save to presets</b>.', tab('presets')],
    ['#exportTop', 'Exporter et enregistrer', 'Ici : GIF animé, PNG, vidéo, spritesheet pour les jeux… Et pense à <b>Ctrl+S</b> pour garder ton projet. Tu peux revoir ce tuto dans <b>Aide › Tutoriels</b>. À toi de jouer !',
      'Export and save', 'Here: animated GIF, PNG, video, spritesheet for games… And remember <b>Ctrl+S</b> to keep your project. You can replay this tour from <b>Help › Tutorials</b>. Your turn!', tab('accueil')],
  ],
  vector: [
    [null, 'Bienvenue en dessin', 'Ici, chaque trait est lisse et reste modifiable après coup, avec un zoom infini : idéal pour du dessin animé. On fait le tour ?',
      'Welcome to drawing', 'Here, every stroke is smooth and stays editable afterwards, with infinite zoom: perfect for cartoons. Shall we take the tour?'],
    ['#toolbar', 'Les outils', '<b>Pinceau B</b> pour dessiner, <b>Gomme E</b> qui efface les traits entiers touchés, <b>Remplissage G</b> (clique dans une forme fermée), Ligne, Rectangle, Ellipse, et le <b>Pointeur V</b> pour déplacer ou agrandir tes traits.',
      'Tools', '<b>Brush B</b> to draw, <b>Eraser E</b> that erases whole strokes it touches, <b>Fill G</b> (click inside a closed shape), Line, Rectangle, Ellipse, and the <b>Pointer V</b> to move or resize your strokes.'],
    ['#sidepanel', 'Le style du trait', 'Choisis la couleur, la taille et le <b>style du pinceau</b> : rond, calligraphie, feutre, néon, pointillés… Le <b>lissage</b> adoucit les traits tremblés.',
      'Stroke style', 'Pick the color, the size and the <b>brush style</b>: round, calligraphy, marker, neon, dots… <b>Smoothing</b> evens out shaky strokes.'],
    ['#viewportWrap', 'La toile', 'Dessine ici. <b>Molette</b> pour zoomer, <b>Espace + glisser</b> pour te déplacer. Avec l’outil <b>Sélection</b>, tire les points blancs d’un trait pour le remodeler.',
      'The canvas', 'Draw here. <b>Wheel</b> to zoom, <b>Space + drag</b> to move around. With the <b>Selection</b> tool, pull a stroke’s white points to reshape it.'],
    ['#ribbonBody', 'Grille et magnétisme', 'Dans l’onglet <b>Grille</b>, affiche une grille et active le <b>magnétisme</b> : les formes s’y accrochent pour des dessins bien droits.',
      'Grid and snapping', 'In the <b>Grid</b> tab, show a grid and turn on <b>snapping</b>: shapes stick to it for neat, straight drawings.', tab('grille')],
    ['#timeline table.tl', 'Les calques', 'Chaque ligne est un calque : décor, personnage, ombres… L’<b>œil</b> masque un calque, le <b>cadenas</b> le protège. Double-clic sur un nom pour le renommer.',
      'Layers', 'Each row is a layer: background, character, shadows… The <b>eye</b> hides a layer, the <b>lock</b> protects it. Double-click a name to rename it.'],
    ['#timeline .tl-controls', 'Animer', 'Chaque colonne est une frame. Duplique la frame (<b>Maj+N</b>), modifie un peu ton dessin, recommence… La <b>pelure d’oignon</b> (<b>U</b>) montre les frames voisines en transparence, et <b>Entrée</b> lance la lecture.',
      'Animate', 'Each column is a frame. Duplicate the frame (<b>Shift+N</b>), change your drawing a little, repeat… <b>Onion skin</b> (<b>U</b>) shows neighboring frames see-through, and <b>Enter</b> plays it.'],
    ['#exportTop', 'Exporter et enregistrer', 'Exporte en GIF, vidéo ou PNG, ou envoie ton animation au <b>montage</b> pour ajouter musique et textes. Pense à <b>Ctrl+S</b> ! Ce tuto se revoit dans <b>Aide › Tutoriels</b>.',
      'Export and save', 'Export as GIF, video or PNG, or send your animation to the <b>video edit</b> to add music and text. Remember <b>Ctrl+S</b>! You can replay this tour from <b>Help › Tutorials</b>.', tab('accueil')],
  ],
  montage: [
    [null, 'Bienvenue dans le montage', 'Assemble tes vidéos, animations, images et musiques, ajoute des textes, des transitions et des effets, puis exporte en MP4. Petite visite ?',
      'Welcome to video editing', 'Put together your videos, animations, images and music, add text, transitions and effects, then export to MP4. Quick tour?'],
    ['.mt-lib', 'La bibliothèque', 'Tout ce que tu peux ajouter : <b>Médias</b>, <b>Texte</b>, <b>Stickers</b>, <b>Formes</b>, <b>Effets</b>, <b>Transitions</b>, <b>Filtres</b>, <b>Audio</b> (bruitages, voix off) et <b>En ligne</b> (médias libres de droits).',
      'The library', 'Everything you can add: <b>Media</b>, <b>Text</b>, <b>Stickers</b>, <b>Shapes</b>, <b>Effects</b>, <b>Transitions</b>, <b>Filters</b>, <b>Audio</b> (sound effects, voice-over) and <b>Online</b> (royalty-free media).'],
    ['.mt-lib-actions', 'Importer', 'Importe tes vidéos, images, GIF, musiques ou animations Animotion — ou glisse-les directement sur la fenêtre. Ensuite, glisse un média sur la timeline.',
      'Import', 'Import your videos, images, GIFs, music or Animotion animations — or drop them straight onto the window. Then drag a media item onto the timeline.'],
    ['.mt-stage', 'L’aperçu', 'Ta vidéo telle qu’elle sera exportée. Clique un élément pour le sélectionner : glisse-le pour le déplacer, tire ses <b>coins</b> pour la taille, le <b>rond</b> pour le tourner.',
      'The preview', 'Your video as it will be exported. Click an item to select it: drag it to move it, pull its <b>corners</b> to resize, the <b>circle</b> to rotate it.'],
    ['.mt-controls', 'La lecture', '<b>Espace</b> pour lire ou mettre en pause, les flèches pour avancer image par image, la boucle, le son et le plein écran.',
      'Playback', '<b>Space</b> to play or pause, the arrows to step frame by frame, loop, sound and full screen.'],
    ['.mt-insp', 'Les réglages', 'Tous les réglages de l’élément sélectionné : position, taille, couleurs, animations d’entrée et de sortie, transition, son, étalonnage… Sans sélection : le format de la vidéo (16:9, TikTok…).',
      'Settings', 'All the settings of the selected item: position, size, colors, in and out animations, transition, sound, color grading… With nothing selected: the video format (16:9, TikTok…).'],
    ['.mt-tl', 'La timeline', 'Chaque ligne est une piste : les éléments du haut passent devant. Glisse un clip pour le déplacer, ses <b>bords</b> pour le raccourcir. <b>Ctrl + molette</b> pour zoomer.',
      'The timeline', 'Each row is a track: items on top are in front. Drag a clip to move it, its <b>edges</b> to shorten it. <b>Ctrl + wheel</b> to zoom.'],
    ['.mt-tl-bar', 'Les outils de montage', '<b>S</b> coupe le clip à la tête de lecture, Suppr l’efface, et tu peux dupliquer, figer une image, extraire le son, aimanter les clips et poser des marqueurs (<b>M</b>).',
      'Editing tools', '<b>S</b> splits the clip at the playhead, Del removes it, and you can duplicate, freeze a frame, extract the sound, snap clips and add markers (<b>M</b>).'],
    ['.mt-top .export-top', 'Exporter', 'Exporte en MP4, WebM, GIF ou image. <b>Ctrl+S</b> enregistre ton montage. Ce tuto se revoit avec le bouton <b>Tuto</b> en haut, ou dans <b>Aide › Tutoriels</b>. Bon montage !',
      'Export', 'Export as MP4, WebM, GIF or image. <b>Ctrl+S</b> saves your edit. Replay this tour with the <b>Tour</b> button at the top, or from <b>Help › Tutorials</b>. Happy editing!'],
  ],
};

let current = null; // visite en cours
const visible = (e) => { const r = e?.getBoundingClientRect(); return r && r.width > 4 && r.height > 4; };

/** Lance la visite d'un mode ('pixel', 'vector' ou 'montage') */
export function startTour(mode) {
  const steps = TOURS[mode];
  if (!steps) return;
  current?.end();
  store('tour.' + mode, true);
  const en = lang === 'en';
  const ov = el('div', 'tour no-i18n');
  const spot = el('div', 'tour-spot');
  const bub = el('div', 'tour-bubble');
  ov.append(spot, bub);
  document.body.appendChild(ov);
  let i = 0, target = null;

  const place = () => {
    const W = innerWidth, H = innerHeight;
    if (target && visible(target)) {
      const r = target.getBoundingClientRect(), pad = 6;
      Object.assign(spot.style, { display: '', left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
      // la bulle va là où il y a de la place : dessous, dessus, à droite ou à gauche
      const bw = bub.offsetWidth, bh = bub.offsetHeight, gap = 16;
      const cands = [
        [r.left + r.width / 2 - bw / 2, r.bottom + gap, H - r.bottom - gap >= bh],
        [r.left + r.width / 2 - bw / 2, r.top - gap - bh, r.top - gap >= bh],
        [r.right + gap, r.top + r.height / 2 - bh / 2, W - r.right - gap >= bw],
        [r.left - gap - bw, r.top + r.height / 2 - bh / 2, r.left - gap >= bw],
      ];
      const [x, y] = cands.find((c) => c[2]) || [W / 2 - bw / 2, H / 2 - bh / 2];
      bub.style.left = Math.max(12, Math.min(W - bw - 12, x)) + 'px';
      bub.style.top = Math.max(12, Math.min(H - bh - 12, y)) + 'px';
    } else {
      // pas de zone à montrer : bulle au centre, l'écran assombri
      Object.assign(spot.style, { display: '', left: W / 2 + 'px', top: H / 2 + 'px', width: '0px', height: '0px' });
      bub.style.left = (W - bub.offsetWidth) / 2 + 'px';
      bub.style.top = (H - bub.offsetHeight) / 2 + 'px';
    }
  };

  const show = (k) => {
    i = Math.max(0, Math.min(steps.length - 1, k));
    const [sel, tf, xf, te, xe, before] = steps[i];
    before?.();
    target = sel ? document.querySelector(sel) : null;
    const last = i === steps.length - 1;
    bub.innerHTML = `<div class="tour-step">${i + 1} / ${steps.length}</div><h3>${en ? te : tf}</h3><p>${en ? xe : xf}</p>
      <div class="tour-foot"><button class="btn tour-skip">${en ? 'Skip' : 'Passer'}</button><span class="grow"></span>
      ${i ? `<button class="btn tour-prev">${en ? 'Back' : 'Précédent'}</button>` : ''}
      <button class="btn primary tour-next">${last ? (en ? 'Got it!' : 'C’est parti !') : en ? 'Next' : 'Suivant'}</button></div>`;
    bub.querySelector('.tour-skip').onclick = end;
    bub.querySelector('.tour-prev')?.addEventListener('click', () => show(i - 1));
    bub.querySelector('.tour-next').onclick = () => (last ? end() : show(i + 1));
    // l'onglet du ruban vient peut-être de changer : on attend qu'il soit dessiné
    requestAnimationFrame(() => requestAnimationFrame(place));
    bub.querySelector('.tour-next').focus();
  };

  const onKey = (e) => {
    if (e.key === 'Escape') end();
    else if (e.key === 'ArrowRight' || e.key === 'Enter') { if (i < steps.length - 1) show(i + 1); else end(); }
    else if (e.key === 'ArrowLeft') show(i - 1);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  function end() {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    ov.remove();
    current = null;
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', place);
  current = { end };
  show(0);
}

/** Première entrée dans un mode : la visite se lance toute seule (une seule fois) */
export function maybeTour(mode) {
  if (store('tour.' + mode) || navigator.webdriver) return; // (pas pendant les tests automatiques)
  setTimeout(() => {
    if (!current && !document.querySelector('.modal-overlay')) startTour(mode);
  }, 600);
}

export const tourRunning = () => !!current;
