// Mode Montage : liste des actions (Ctrl+K), menus clic droit et menu « Outils »
import { M, selectedClips, commit } from './model.js';
import * as E from './edit.js';
import * as X from './pro.js';
import { seek, range } from './player.js';
import { showMenu } from '../ctxmenu.js';
import { normalize, denoise, detectBeats } from './audiotools.js';
import { toast } from '../dialogs.js';

const onSound = (fn) => () => { const c = selectedClips().find((x) => x.type === 'audio' || x.type === 'video'); if (c) fn(c); else toast('Sélectionne d’abord un son ou une vidéo'); };
/** Les outils automatiques, rangés comme dans le menu « Outils » */
export const TOOLS = () => [
  { label: 'Couper les silences…', icon: 'cut', tip: 'Enlève les blancs d’une vidéo où quelqu’un parle, et resserre le tout', act: X.cutSilencesDialog },
  { label: 'Séparer les plans', icon: 'film', tip: 'Coupe la vidéo à chaque changement de plan', act: X.splitScenes },
  { label: 'Zoom alterné', icon: 'zoomIn', tip: 'Agrandit un clip sur deux : les coupes se voient moins', act: () => X.alternateZoom() },
  { label: 'Coup de zoom ici', icon: 'bolt', tip: 'Zoom rapide à la tête de lecture, puis retour', act: () => X.punchZoom() },
  '-',
  { label: 'Détecter le rythme', icon: 'beat', tip: 'Pose un marqueur sur chaque temps fort de la musique', act: onSound(detectBeats) },
  { label: 'Caler les clips sur le rythme', icon: 'magnet', tip: 'Chaque coupe tombe sur un marqueur', act: X.fitToMarkers },
  { label: 'Baisser la musique sous les voix', icon: 'voice', tip: 'La musique sélectionnée baisse quand un autre son se fait entendre, puis remonte', act: X.duckSelected },
  { label: 'Normaliser le volume', icon: 'speaker', act: onSound(normalize) },
  { label: 'Réduire le bruit', icon: 'clean', act: onSound(denoise) },
  '-',
  { label: 'Mettre à l’envers', icon: 'swap', tip: 'La vidéo, le son ou l’animation joue de la fin vers le début', act: X.reverseSelected },
  { label: 'Boucher les trous', icon: 'merge', tip: 'Les clips de la ligne s’enchaînent sans vide', act: () => (selectedClips().length ? X.closeGapsSelected() : X.closeGaps()) },
  '-',
  { label: 'Ajouter un chrono', icon: 'clock', act: () => X.addCounter('up') },
  { label: 'Ajouter un compte à rebours', icon: 'clock', act: () => X.addCounter('down') },
  { label: 'Ajouter un nombre qui monte', icon: 'text', tip: 'De 0 à 1 000 abonnés…', act: () => X.addCounter('number') },
  { label: 'Ajouter une barre de progression', icon: 'line', tip: 'Elle se remplit en bas de l’image pendant toute la vidéo', act: () => X.addProgressBar() },
];
const EDIT = () => [
  { label: 'Couper ici', icon: 'cut', kbd: 'S', act: () => E.split() },
  { label: 'Couper le début jusqu’ici', icon: 'prev', kbd: 'Q', act: () => E.trimTo('start') },
  { label: 'Couper la fin à partir d’ici', icon: 'next', kbd: 'W', act: () => E.trimTo('end') },
  { label: 'Copier', icon: 'copy', kbd: 'Ctrl+C', act: () => E.copySelected() },
  { label: 'Coller', icon: 'paste', kbd: 'Ctrl+V', act: () => E.paste() },
  { label: 'Dupliquer', icon: 'dup', kbd: 'Ctrl+D', act: () => E.duplicateSelected() },
  { label: 'Copier les réglages', icon: 'brush', kbd: 'Ctrl+Maj+C', act: X.copyLook },
  { label: 'Coller les réglages', icon: 'paste', kbd: 'Ctrl+Maj+V', act: X.pasteLook },
  { label: 'Remettre à zéro', icon: 'undo', act: X.resetLook },
  { label: 'Grouper', icon: 'merge', kbd: 'Ctrl+G', act: X.groupSelected },
  { label: 'Dégrouper', icon: 'layers', kbd: 'Ctrl+Maj+G', act: X.ungroupSelected },
  { label: 'Activer / désactiver', icon: 'eyeOff', kbd: 'D', act: X.toggleOff },
  { label: 'Échanger avec le clip d’avant', icon: 'chevL', act: () => X.swapNeighbour(-1) },
  { label: 'Échanger avec le clip d’après', icon: 'chevR', act: () => X.swapNeighbour(1) },
  { label: 'Figer l’image', icon: 'freeze', act: () => E.freezeFrame() },
  { label: 'Extraire le son', icon: 'music', act: () => E.extractAudio() },
  { label: 'Supprimer', icon: 'trash', kbd: 'Suppr', act: () => E.removeSelected(false) },
  { label: 'Supprimer et resserrer', icon: 'trash', kbd: 'Maj+Suppr', act: () => E.removeSelected(true) },
];
const NAV = () => [
  { label: 'Zone de travail : début ici', icon: 'first', kbd: 'I', act: () => X.setRange('a') },
  { label: 'Zone de travail : fin ici', icon: 'last', kbd: 'O', act: () => X.setRange('b') },
  { label: 'Zone de travail sur la sélection', icon: 'select', act: X.rangeOnSelection },
  { label: 'Retirer la zone de travail', icon: 'close', kbd: 'Alt+X', act: X.clearRange },
  { label: 'Coupe précédente', icon: 'up', kbd: '↑', act: () => X.jump(-1) },
  { label: 'Coupe suivante', icon: 'down', kbd: '↓', act: () => X.jump(1) },
  { label: 'Ajouter un marqueur', icon: 'flag', kbd: 'M', act: () => E.toggleMarker() },
  { label: 'Tout sélectionner après la tête de lecture', icon: 'last', act: X.selectAfter },
  { label: 'Ajouter un titre', icon: 'text', kbd: 'T', act: () => E.addText('titre') },
];
/** Toutes les actions du montage pour Ctrl+K */
export const allActions = (extra = []) => [['Outils', TOOLS()], ['Clips', EDIT()], ['Timeline', NAV()], ['Projet', extra]]
  .flatMap(([where, list]) => list.filter((x) => x !== '-').map((x) => ({ tab: 'Montage', where, tip: x.tip || '', ...x })));

export const toolsMenu = (x, y) => showMenu(x, y, TOOLS(), 'Outils');
const by = (list, ...labels) => labels.map((l) => (l === '-' ? '-' : list.find((x) => x.label === l)));

export function clipMenu(x, y, c) {
  const e = EDIT(), t = TOOLS(), n = M.sel.size, visual = !['audio', 'effect'].includes(c.type), snd = ['audio', 'video'].includes(c.type);
  const rev = by(t, 'Mettre à l’envers')[0];
  showMenu(x, y, [
    ...by(e, 'Couper ici', '-', 'Copier', 'Coller', 'Dupliquer', '-', 'Copier les réglages', 'Coller les réglages', visual && 'Remettre à zéro', '-').filter(Boolean),
    { label: 'Renommer…', icon: 'rename', act: () => X.renameClip(c) },
    { label: 'Couleur', icon: 'palette', items: X.TAGS.map(([v, l]) => ({ label: l, img: v ? dot(v) : undefined, icon: v ? undefined : 'close', act: () => X.tagSelected(v) })) },
    { ...by(e, 'Activer / désactiver')[0], label: c.off ? 'Réactiver' : 'Désactiver', icon: c.off ? 'eye' : 'eyeOff' },
    n > 1 && by(e, 'Grouper')[0], c.group && by(e, 'Dégrouper')[0],
    '-',
    visual && { label: 'Mise en page', icon: 'grid', items: Object.entries(E.LAYOUTS).map(([id, [l]]) => ({ label: l, act: () => { for (const k of selectedClips()) if (!['audio', 'effect'].includes(k.type)) E.layoutClip(k, id); commit(); } })) },
    (c.type === 'video' || c.type === 'audio') && { label: 'Vitesse', icon: 'clock', items: [0.25, 0.5, 0.75, 1, 1.5, 2, 4].map((v) => ({ label: `×${v}`, act: () => { for (const k of selectedClips()) if (['video', 'audio', 'gif', 'anim'].includes(k.type)) E.setSpeed(k, v); commit(); } })) },
    c.type === 'video' && by(e, 'Figer l’image')[0], c.type === 'video' && by(e, 'Extraire le son')[0],
    (snd || c.type === 'gif' || c.type === 'anim') && { ...rev, label: c.reverse || c.revFrom ? 'Remettre à l’endroit' : rev.label },
    snd && by(t, 'Couper les silences…')[0], c.type === 'video' && by(t, 'Séparer les plans')[0],
    c.type === 'audio' && by(t, 'Baisser la musique sous les voix')[0], c.type === 'audio' && by(t, 'Détecter le rythme')[0],
    '-',
    { label: 'Déplacer', icon: 'swap', items: by(e, 'Échanger avec le clip d’avant', 'Échanger avec le clip d’après') },
    by(NAV(), 'Zone de travail sur la sélection')[0],
    '-',
    ...by(e, 'Supprimer', 'Supprimer et resserrer').map((i) => ({ ...i, danger: true })),
  ].filter(Boolean));
}
const dot = (color) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"><circle cx="7" cy="7" r="6" fill="${color}"/></svg>`);

export function headMenu(x, y, t) {
  const i = M.project.tracks.indexOf(t);
  showMenu(x, y, [
    { label: 'Monter la ligne', icon: 'up', disabled: i === M.project.tracks.length - 1, act: () => X.moveTrack(t.id, 1) },
    { label: 'Descendre la ligne', icon: 'down', disabled: i === 0, act: () => X.moveTrack(t.id, -1) },
    { label: 'Insérer une ligne au-dessus', icon: 'plus', act: () => X.insertTrack(t.id) },
    '-',
    { label: 'N’entendre que cette ligne', icon: 'speaker', act: () => X.soloTrack(t.id) },
    { label: 'Sélectionner ses clips', icon: 'select', act: () => X.selectTrack(t.id) },
    { label: 'Boucher les trous', icon: 'merge', act: () => X.closeGaps([t.id]) },
    '-',
    { label: 'Supprimer la ligne', icon: 'trash', danger: true, act: () => E.removeTrack(t.id) },
  ]);
}
export function markerMenu(x, y, m) {
  showMenu(x, y, [
    { label: 'Nommer le marqueur…', icon: 'rename', act: () => X.renameMarker(m) },
    { label: 'Aller ici', icon: 'play', act: () => seek(+m) },
    '-',
    { label: 'Retirer le marqueur', icon: 'trash', danger: true, act: () => X.removeMarker(m) },
    { label: 'Retirer tous les marqueurs', icon: 'trash', danger: true, act: () => { M.project.markers = []; M.project.markerNames = {}; commit(); } },
  ]);
}
export function emptyMenu(x, y, t, track) {
  showMenu(x, y, [
    { label: 'Coller ici', icon: 'paste', disabled: !M.clipboard?.length, act: () => { seek(t); E.paste(); } },
    { label: 'Placer la tête de lecture ici', icon: 'play', act: () => seek(t) },
    { label: 'Ajouter un marqueur ici', icon: 'flag', act: () => E.toggleMarker(t) },
    track && !track.locked && { label: 'Boucher les trous de la ligne', icon: 'merge', act: () => X.closeGaps([track.id]) },
    range() && '-', range() && by(NAV(), 'Retirer la zone de travail')[0],
  ].filter(Boolean));
}
