// Clics droits de l'appli : sur le dessin (outils de sélection), sur un calque, sur une frame
import { app, curLayer } from './state.js';
import * as Tl from './tools.js';
import * as A from './actions.js';
import * as FX from './effects.js';
import * as TW from './tween.js';
import * as P from './presets.js';
import { showMenu } from './ctxmenu.js';
import { showImageAdjust } from './imageedit.js';
import { BLEND_MODES } from './render.js';
import * as X from './plus.js';
import { showExportDialog } from './exportdialog.js';

const hasSel = () => (app.mode === 'pixel' ? !!(app.floating || app.sel) : app.vsel.size > 0);

/** Sous-menu « Ajouter un preset » : les fonds et les éléments enregistrés, avec leur miniature */
export function presetSubmenu() {
  return P.getPresets().map((p) => ({ label: p.name + (p.scene ? ` (${P.presetInfo(p)})` : p.kind === 'fond' ? ' (fond)' : ''), img: p.thumb, act: () => P.insertPreset(p, 'layer') }));
}

/** Sous-menu « Ordre » : passer la sélection devant ou derrière */
function orderMenu(pixel) {
  const o = Tl.orderInfo();
  if (!o) return null;
  const items = pixel
    ? [
      { label: 'Devant le reste du calque', icon: 'up', disabled: !o.behind, act: () => Tl.arrange('front') },
      { label: 'Derrière le reste du calque', icon: 'down', disabled: o.behind, act: () => Tl.arrange('back') },
      '-',
      { label: 'Monter d’un calque', icon: 'layers', disabled: !o.up, act: () => Tl.arrange('up') },
      { label: 'Descendre d’un calque', icon: 'layers', disabled: !o.down, act: () => Tl.arrange('down') },
    ]
    : [
      { label: 'Premier plan', icon: 'up', disabled: !o.front, act: () => Tl.arrange('front') },
      { label: 'Avancer', icon: 'up', disabled: !o.front, act: () => Tl.arrange('forward') },
      { label: 'Reculer', icon: 'down', disabled: !o.back, act: () => Tl.arrange('backward') },
      { label: 'Arrière-plan', icon: 'down', disabled: !o.back, act: () => Tl.arrange('back') },
    ];
  return { label: 'Ordre', icon: 'layers', items };
}

export function openCanvasMenu(e) {
  const sel = hasSel(), pixel = app.mode === 'pixel';
  showMenu(e.clientX, e.clientY, [
    { label: 'Copier', icon: 'copy', kbd: 'Ctrl+C', disabled: !sel, act: () => Tl.copySel() },
    { label: 'Couper', icon: 'cut', kbd: 'Ctrl+X', disabled: !sel, act: () => Tl.cutSel() },
    { label: 'Coller', icon: 'paste', kbd: 'Ctrl+V', disabled: !app.clipboard, act: () => Tl.paste() },
    { label: 'Dupliquer', icon: 'dup', disabled: !sel, kbd: 'Ctrl+J', act: X.duplicateSelection },
    { label: 'Supprimer', icon: 'trash', kbd: 'Suppr', disabled: !sel, danger: true, act: () => Tl.deleteSel() },
    sel ? orderMenu(pixel) : null,
    '-',
    { label: 'Enregistrer dans les presets…', icon: 'star', disabled: !sel, act: () => P.savePreset('selection') },
    { label: 'Enregistrer le calque dans les presets…', icon: 'layers', act: () => P.savePreset('layer') },
    { label: 'Enregistrer toute l’image (tous les calques)…', icon: 'image', act: () => P.savePreset('frame') },
    { label: 'Ajouter un preset', icon: 'plus', items: presetSubmenu(), empty: 'Aucun preset pour l’instant' },
    '-',
    { label: 'Miroir horizontal', icon: 'flipH', kbd: 'Maj+H', act: () => Tl.transform('flipH') },
    { label: 'Miroir vertical', icon: 'flipV', kbd: 'Maj+V', act: () => Tl.transform('flipV') },
    pixel ? { label: 'Pivoter de 90°', icon: 'rotCW', act: () => Tl.transform('rotCW') } : null,
    { label: 'Modifier l’image…', icon: 'wand', act: () => showImageAdjust() },
    { label: 'Remplacer une couleur…', icon: 'swap', act: () => A.replaceColorDialog() },
    pixel ? { label: 'Contour…', icon: 'sparkle', act: () => FX.outlineDialog() } : null,
    pixel ? { label: 'Ombre portée…', icon: 'layers', act: () => FX.shadowDialog() } : null,
    '-',
    { label: 'Tout sélectionner', icon: 'select', kbd: 'Ctrl+A', act: () => Tl.selectAll() },
    { label: 'Inverser la sélection', icon: 'swap', kbd: 'Ctrl+Maj+I', act: X.invertSelection },
    pixel ? { label: 'Agrandir la zone de 1 px', icon: 'plus', disabled: !sel, act: () => X.growSelection(1) } : null,
    pixel ? { label: 'Réduire la zone de 1 px', icon: 'fit', disabled: !sel, act: () => X.growSelection(-1) } : null,
    { label: 'Centrer', icon: 'one', items: [
      { label: 'Au milieu', act: () => X.centerSelection() },
      { label: 'Horizontalement', act: () => X.centerSelection('x') },
      { label: 'Verticalement', act: () => X.centerSelection('y') },
    ] },
    { label: 'Désélectionner', icon: 'close', kbd: 'Échap', disabled: !sel, act: X.deselect },
  ], sel ? 'Sélection' : curLayer().name);
}

export function openLayerMenu(e, li) {
  const d = app.doc, l = d.layers[li];
  A.setLayer(li);
  showMenu(e.clientX, e.clientY, [
    { label: 'Nouveau calque', icon: 'layerAdd', act: () => A.addLayer() },
    { label: 'Dupliquer', icon: 'dup', act: () => A.duplicateLayer() },
    { label: 'Renommer…', icon: 'rename', act: () => A.renameLayer(li) },
    '-',
    { label: l.visible ? 'Masquer' : 'Afficher', icon: l.visible ? 'eyeOff' : 'eye', act: () => A.toggleLayerProp(li, 'visible') },
    { label: 'Afficher seulement ce calque', icon: 'eye', disabled: d.layers.length < 2, act: () => X.soloLayer(li) },
    { label: 'Animer le calque…', icon: 'motion', act: X.animateLayerDialog },
    { label: l.locked ? 'Déverrouiller' : 'Verrouiller', icon: l.locked ? 'unlock' : 'lock', act: () => A.toggleLayerProp(li, 'locked') },
    { label: 'Monter', icon: 'up', disabled: li >= d.layers.length - 1, act: () => A.moveLayer(1) },
    { label: 'Descendre', icon: 'down', disabled: li <= 0, act: () => A.moveLayer(-1) },
    { label: 'Fusionner avec le calque du dessous', icon: 'merge', disabled: li <= 0, act: () => A.mergeDown() },
    { label: l.ref ? 'Ne plus être un calque de référence' : 'Calque de référence (jamais exporté)', icon: 'image', act: () => A.toggleLayerProp(li, 'ref') },
    { label: 'Mode de fusion', icon: 'layers', items: BLEND_MODES.map(([id, label]) => ({ label, icon: (l.blend || 'normal') === id ? 'check' : null, act: () => A.setLayerBlend(id, li) })) },
    '-',
    { label: 'Enregistrer dans les presets…', icon: 'star', act: () => P.savePreset('layer') },
    { label: 'Ajouter un preset', icon: 'plus', items: presetSubmenu(), empty: 'Aucun preset pour l’instant' },
    '-',
    { label: 'Supprimer le calque', icon: 'trash', danger: true, disabled: d.layers.length <= 1, act: () => A.deleteLayer() },
  ], l.name);
}

export function openFrameMenu(e, fi) {
  const d = app.doc;
  A.setFrame(fi);
  showMenu(e.clientX, e.clientY, [
    { label: 'Nouvelle frame après', icon: 'plus', kbd: 'N', act: () => A.addFrame() },
    { label: 'Dupliquer', icon: 'dup', kbd: 'Maj+N', act: () => A.duplicateFrame() },
    { label: 'Copier la frame', icon: 'copy', act: X.copyFrame },
    { label: 'Coller la frame après', icon: 'paste', disabled: !X.hasFrameClip(), act: X.pasteFrame },
    { label: 'Aller à la frame…', icon: 'right', disabled: d.frames.length < 2, act: X.goToFrame },
    { label: 'Durée de la frame…', icon: 'clock', act: () => A.setFrameDuration(fi) },
    '-',
    { label: 'Déplacer à gauche', icon: 'left', disabled: fi <= 0, act: () => A.moveFrame(-1) },
    { label: 'Déplacer à droite', icon: 'right', disabled: fi >= d.frames.length - 1, act: () => A.moveFrame(1) },
    '-',
    { label: 'Créer un tag d’animation ici…', icon: 'flag', act: () => A.tagDialog(null, fi) },
    d.mode === 'vector' ? { label: 'Interpoler jusqu’à la frame suivante…', icon: 'motion', disabled: d.frames.length < 2, act: () => TW.interpolateDialog(fi) } : null,
    '-',
    { label: 'Supprimer la frame', icon: 'trash', danger: true, disabled: d.frames.length <= 1, act: () => A.deleteFrame() },
  ], `Frame ${fi + 1}`);
}

export function openTagMenu(e, t) {
  const d = app.doc, r = d.tagRange(t) || [0, 0];
  showMenu(e.clientX, e.clientY, [
    { label: app.playTag === t.id ? 'Lire toute l’animation' : 'Lire en boucle', icon: 'loop', act: () => { A.selectTag(t.id); if (app.playTag && !app.playing) A.startPlay(); } },
    { label: 'Modifier (nom, frames, couleur)…', icon: 'rename', act: () => A.tagDialog(t.id) },
    { label: 'Exporter ce tag…', icon: 'export', act: () => showExportDialog(null, { from: r[0], to: r[1] }) },
    '-',
    { label: 'Supprimer le tag', icon: 'trash', danger: true, act: () => A.deleteTag(t.id) },
  ], `${t.name} · frames ${r[0] + 1}–${r[1] + 1}`);
}
