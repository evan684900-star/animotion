import { BLEND_MODES } from './render.js';
import { app, on, curLayer, curFrame, refreshUI } from './state.js';
import { el, escapeHtml, parseColor, ctx2d, rgbToHex } from './util.js';
import * as X from './plus.js';
import { icon } from './icons.js';
import * as A from './actions.js';
import { TOOL_DEFS, toolsFor, setTool, selectedShapes, PIXEL_BRUSHES, inBrush } from './tools.js';
import { VECTOR_BRUSHES, strokeBrush } from './render.js';
import { sizeControl, colorPair } from './ribbon.js';
import { canUndo } from './history.js';

// ---------------------------------------------------------- Barre d'outils verticale
function renderToolbar() {
  const tb = document.getElementById('toolbar');
  tb.innerHTML = '';
  if (!app.doc) return;
  for (const t of toolsFor(app.mode)) {
    const d = TOOL_DEFS[t];
    const b = el('button', 'tbtn' + (app.tool === t ? ' active' : ''), icon(d.icon, 20));
    b.title = `${d.label} (${d.key})`;
    b.onclick = () => setTool(t);
    tb.appendChild(b);
  }
}

// ---------------------------------------------------------- Panneau de droite
function swatch(hex, extraCls = '') {
  const transp = hex === 'transparent';
  const s = el('button', 'sw' + (hex === app.color ? ' sel' : '') + (transp ? ' is-transparent' : '') + extraCls);
  if (!transp) s.style.background = hex;
  s.title = (transp ? 'Transparent (efface)' : hex) + ' — clic : couleur 1, clic droit : couleur 2';
  s.onclick = () => A.setColor(hex);
  s.oncontextmenu = (e) => {
    e.preventDefault();
    A.setColor(hex, true);
  };
  return s;
}

function section(title, ...children) {
  const s = el('div', 'psec');
  s.appendChild(el('h3', null, title));
  s.append(...children);
  return s;
}

function renderPanel() {
  const p = document.getElementById('sidepanel');
  const scroll = p.scrollTop;
  p.innerHTML = '';
  if (!app.doc) return;

  // Couleurs
  const hex = el('input', 'hex');
  hex.value = app.color === 'transparent' ? 'Transparent' : app.color;
  hex.spellcheck = false;
  hex.onchange = () => {
    const v = /^transp/i.test(hex.value.trim()) ? 'transparent' : parseColor(hex.value);
    if (v) A.setColor(v);
    else hex.value = app.color === 'transparent' ? 'Transparent' : app.color;
  };
  const row = el('div', 'color-row');
  row.append(colorPair(), stack(el('span', 'muted', 'Hex'), hex));
  hex.title = 'Accepte #ff8800, 255 136 0, rgb(…), hsl(…) ou un nom anglais comme « gold »';
  // nuances de la couleur, du sombre au clair : pour ombrer sans chercher
  const sh = el('div', 'shades');
  for (const c of X.shades(app.color)) sh.appendChild(swatch(c));
  if (sh.children.length) {
    const more = el('button', 'sw add', icon('plus', 12));
    more.title = 'Ajouter ces nuances à la palette';
    more.onclick = X.addShades;
    sh.appendChild(more);
  }
  p.appendChild(section('Couleur', row, sh));

  // Palette
  const pal = el('div', 'swatches');
  pal.appendChild(swatch('transparent')); // toujours en premier : peindre avec = effacer
  app.palette.forEach((c, i) => {
    const s = swatch(c);
    if (i < 9) s.title += ` · touche ${i + 1}`;
    s.addEventListener('auxclick', (e) => {
      if (e.button === 1) A.removeFromPalette(c);
    });
    pal.appendChild(s);
  });
  const add = el('button', 'sw add', icon('plus', 14));
  add.title = 'Ajouter la couleur actuelle à la palette (clic molette sur une case pour la retirer)';
  add.onclick = () => A.addToPalette();
  pal.appendChild(add);
  p.appendChild(section(`Palette · ${escapeHtml(app.paletteName)}`, pal));

  if (app.recentColors.length) {
    const rec = el('div', 'swatches');
    for (const c of app.recentColors) rec.appendChild(swatch(c));
    p.appendChild(section('Récentes', rec));
  }

  // Outil
  const d = TOOL_DEFS[app.tool];
  const toolBox = el('div', 'tool-opts');
  const hasSize = !['picker', 'select', 'pointer', 'hand', 'bucket', 'wand', 'lasso', 'gradient', 'text'].includes(app.tool);
  if (hasSize) toolBox.append(el('span', 'muted', 'Taille'), sizeControl());
  // forme du pinceau : crayon/gomme/formes en pixel art, pinceau en dessin
  const pixelShape = app.mode === 'pixel' && ['pencil', 'eraser', 'line', 'rect', 'ellipse'].includes(app.tool);
  const vecShape = app.mode === 'vector' && ['brush', 'line', 'rect', 'ellipse'].includes(app.tool);
  if (pixelShape || vecShape) {
    const list = pixelShape ? PIXEL_BRUSHES : VECTOR_BRUSHES, key = pixelShape ? 'pixelBrush' : 'vectorBrush';
    const row = el('div', 'brush-shapes');
    for (const [id, , label] of list) {
      const b = el('button', 'brush-shape' + ((app[key] || list[0][0]) === id ? ' active' : ''));
      b.appendChild(brushPreview(id, pixelShape));
      b.title = label;
      b.onclick = () => { app[key] = id; try { localStorage.setItem('animotion.' + key, id); } catch {} refreshUI(); };
      row.appendChild(b);
    }
    toolBox.append(el('span', 'muted', pixelShape ? 'Forme du crayon' : 'Style du pinceau'), row);
  }
  if (app.mode === 'pixel') pixelProOptions(toolBox);
  if (['rect', 'ellipse'].includes(app.tool)) {
    const c = el('label', 'rcheck');
    c.innerHTML = `<input type="checkbox" ${app.fillShapes ? 'checked' : ''}><span>Remplir avec la couleur 2</span>`;
    c.querySelector('input').onchange = (e) => (app.fillShapes = e.target.checked);
    toolBox.appendChild(c);
  }
  if (app.tool === 'brush') {
    const c = el('label', 'rcheck');
    c.innerHTML = `<input type="checkbox" ${app.smoothing ? 'checked' : ''}><span>Lissage du trait</span>`;
    c.querySelector('input').onchange = (e) => (app.smoothing = e.target.checked);
    toolBox.appendChild(c);
    const pz = el('label', 'rcheck');
    pz.innerHTML = `<input type="checkbox" ${app.pressure ? 'checked' : ''}><span>Pression du stylet (tablette graphique)</span>`;
    pz.title = 'Avec un stylet, appuyer plus fort épaissit le trait (pinceau rond, feutre et néon)';
    pz.querySelector('input').onchange = (e) => { app.pressure = e.target.checked; try { localStorage.setItem('animotion.pressure', app.pressure ? '1' : '0'); } catch {} };
    toolBox.appendChild(pz);
  }
  const tips = {
    pencil: 'Clic gauche : couleur 1 · clic droit : couleur 2 · Maj+clic : ligne depuis le dernier point',
    brush: 'Trait vectoriel lisse, modifiable ensuite avec la Sélection',
    eraser: app.mode === 'pixel' ? 'Efface les pixels' : 'Efface les traits entiers touchés',
    bucket: app.mode === 'pixel' ? 'Remplit une zone de même couleur' : 'Clique dans une forme pour la remplir',
    picker: 'Récupère une couleur du dessin',
    line: 'Maj : angles de 45°', rect: 'Maj : carré parfait', ellipse: 'Maj : cercle parfait',
    pointer: app.mode === 'pixel'
      ? 'Glisse pour sélectionner une zone, déplace-la, tire les poignées blanches pour agrandir ou réduire la zone, et le rond au-dessus pour la tourner (Maj : par 15°)'
      : 'Clique un trait (Maj : plusieurs) ou encadre-les, déplace-les, tire les poignées blanches pour les redimensionner et le rond au-dessus pour les tourner (Maj : par 15°)',
    hand: 'Attrape la toile pour déplacer la vue (aussi : Espace + glisser, ou clic molette)',
    text: app.mode === 'pixel' ? 'Clique où le texte doit commencer : police pixel nette, accents compris, couleur 1' : 'Clique où le texte doit commencer : il devient un élément à déplacer, agrandir ou tourner',
    lasso: app.mode === 'pixel'
      ? 'Entoure une zone à main levée pour la sélectionner, puis glisse-la pour la déplacer · Maj : ajouter · Alt : retirer'
      : 'Entoure des traits à main levée pour les sélectionner · Maj : ajouter · Alt : retirer',
    wand: 'Clique une zone pour la sélectionner, puis glisse-la pour la déplacer · Maj+clic : ajouter · Alt+clic : retirer · Pointeur (V) pour agrandir ou réduire la zone',
    select: app.mode === 'pixel'
      ? 'Glisse pour sélectionner, puis glisse la sélection pour la déplacer. Flèches : décaler d’1 px'
      : 'Clique un trait pour le sélectionner (Maj : plusieurs), déplace-le, ou tire ses points blancs pour le remodeler',
  };
  if (['select', 'pointer', 'hand', 'bucket', 'wand', 'lasso', 'text'].includes(app.tool)) toolBox.appendChild(el('p', 'tip', escapeHtml(tips[app.tool] || '')));
  p.appendChild(section(`Outil · ${d.label}`, toolBox));


  // Calque
  const l = curLayer();
  const op = el('input');
  Object.assign(op, { type: 'range', min: 0, max: 100, value: Math.round(l.opacity * 100) });
  const opv = el('span', 'val', Math.round(l.opacity * 100) + ' %');
  op.oninput = () => {
    A.setLayerOpacity(op.value / 100);
    opv.textContent = op.value + ' %';
  };
  op.onchange = () => A.setLayerOpacity(op.value / 100, true);
  const opRow = el('div', 'size-ctl');
  opRow.append(op, opv);
  // mode de fusion : comment le calque se mélange avec ceux du dessous
  const bl = el('select', 'blend-select');
  for (const [id, label] of BLEND_MODES) {
    const o = el('option', '', escapeHtml(label));
    o.value = id;
    if ((l.blend || 'normal') === id) o.selected = true;
    bl.appendChild(o);
  }
  bl.title = 'Produit : assombrit (ombres) · Écran / Addition : éclaircit (lumières) · Incrustation : renforce le contraste · Couleur : recolore';
  bl.onchange = () => A.setLayerBlend(bl.value);
  p.appendChild(section(`Calque · ${escapeHtml(l.name)}`, el('span', 'muted', 'Opacité'), opRow, el('span', 'muted', 'Mode de fusion'), bl));
  p.scrollTop = scroll;
}

function stack(...n) {
  const s = el('div', 'pstack');
  s.append(...n);
  return s;
}

// ---------------------------------------------------------- Barre d'état
export function renderStatus() {
  const s = document.getElementById('statusbar');
  if (!app.doc) {
    s.innerHTML = '';
    return;
  }
  const h = app.hover;
  const inside = h && h.x >= 0 && h.y >= 0 && h.x < app.doc.width && h.y < app.doc.height;
  const pos = inside ? (app.mode === 'pixel' ? `${Math.floor(h.x)}, ${Math.floor(h.y)}` : `${Math.round(h.x)}, ${Math.round(h.y)}`) : '—';
  // couleur sous le curseur : le pixel visible le plus haut
  let under = '';
  if (inside && app.mode === 'pixel' && !app.playing) {
    const f = curFrame();
    for (let i = app.doc.layers.length - 1; i >= 0 && !under; i--) {
      const l = app.doc.layers[i];
      if (!l.visible || !app.doc.hasContent(l.id, f.id)) continue;
      const c = app.doc.cels.get(app.doc.key(l.id, f.id)), [r, g, b, a] = ctx2d(c).getImageData(Math.floor(h.x), Math.floor(h.y), 1, 1).data;
      if (a) under = rgbToHex(r, g, b);
    }
  }
  const total = app.doc.frames.length > 1 ? app.doc.frames.reduce((t, _, i) => t + app.doc.duration(i), 0) / 1000 : 0;
  s.innerHTML = `
    <span class="st-mode">${app.mode === 'pixel' ? 'Pixel art' : 'Dessin'}</span>
    <span>${app.doc.width} × ${app.doc.height}</span>
    <span>Zoom ${Math.round(app.zoom * 100)} %</span>
    <span>Curseur ${pos}</span>${under ? `<span class="st-col"><i style="background:${under}"></i>${under}</span>` : ''}
    <span>Frame ${app.frameIndex + 1}/${app.doc.frames.length}</span>${total ? `<span>Durée ${total.toFixed(2)} s</span>` : ''}${app.mode === 'pixel' && app.sel ? `<span>Sélection ${app.sel.w} × ${app.sel.h}</span>` : ''}
    <span class="grow"></span>
    <span>${app.dirty ? '● Non enregistré' + (app.lastBackup ? ` · copie de secours ${app.lastBackup.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : '') : ''}</span>`;
}

export function initPanels() {
  on('ui', () => {
    renderToolbar();
    renderPanel();
    renderStatus();
  });
  on('status', renderStatus);
  on('frame', renderStatus);
}

/** Petit aperçu dessiné d'une forme de crayon (pixel) ou d'un style de pinceau (dessin). */
function brushPreview(id, pixel) {
  const S = 22, c = document.createElement('canvas');
  c.width = c.height = S * 2;
  c.style.width = c.style.height = S + 'px';
  const ctx = c.getContext('2d');
  const col = getComputedStyle(document.body).color || '#ddd';
  if (pixel) {
    const n = 9, z = Math.floor((S * 2) / n), o = Math.floor((S * 2 - n * z) / 2);
    ctx.fillStyle = col;
    let seed = 7;
    const rnd = Math.random;
    if (id === 'spray') Math.random = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    try {
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (inBrush(id, n, i, j, i, j)) ctx.fillRect(o + i * z, o + j * z, z, z);
    } finally { Math.random = rnd; }
  } else {
    const p = new Path2D();
    p.moveTo(6, 30); p.bezierCurveTo(14, 4, 26, 4, 30, 22); p.bezierCurveTo(33, 34, 38, 34, 40, 14);
    strokeBrush(ctx, { brush: id, stroke: col, width: 5 }, p);
  }
  return c;
}

const saveOpt = (k, v) => { try { localStorage.setItem('animotion.' + k, v); } catch {} };
function toggle(label, ic, on, fn, title) {
  const b = el('button', 'pp-toggle' + (on ? ' active' : ''));
  b.innerHTML = icon(ic, 15) + `<span>${label}</span>`;
  if (title) b.title = title;
  b.onclick = fn;
  return b;
}
/** Options pro du pixel art : symétrie, pixel perfect, baguette magique */
function pixelProOptions(box) {
  if (['pencil', 'eraser', 'line', 'rect', 'ellipse'].includes(app.tool)) {
    const row = el('div', 'pp-row');
    row.append(
      toggle('Symétrie ↔', 'flipH', app.symH, () => { app.symH = !app.symH; saveOpt('symH', app.symH ? '1' : '0'); refreshUI(); }, 'Ce que tu dessines à gauche se reproduit à droite (axe rose au milieu)'),
      toggle('Symétrie ↕', 'flipV', app.symV, () => { app.symV = !app.symV; saveOpt('symV', app.symV ? '1' : '0'); refreshUI(); }, 'Ce que tu dessines en haut se reproduit en bas'),
    );
    box.append(el('span', 'muted', 'Symétrie en direct'), row);
  }
  if (app.tool === 'pencil') {
    const c = el('label', 'rcheck');
    c.innerHTML = `<input type="checkbox" ${app.pixelPerfect ? 'checked' : ''}><span>Pixel perfect (enlève les escaliers du trait, taille 1)</span>`;
    c.querySelector('input').onchange = (e) => { app.pixelPerfect = e.target.checked; saveOpt('pixelPerfect', app.pixelPerfect ? '1' : '0'); };
    box.appendChild(c);
    const sh = el('label', 'rcheck');
    sh.innerHTML = `<input type="checkbox" ${app.shading ? 'checked' : ''}><span>Ombrage : clic gauche éclaircit, clic droit assombrit (couleurs de la palette)</span>`;
    sh.title = 'Passe sur un dessin pour l’ombrer : chaque pixel prend la couleur voisine de la palette, de la même famille (comme l’encre d’ombrage d’Aseprite)';
    sh.querySelector('input').onchange = (e) => { app.shading = e.target.checked; saveOpt('shading', app.shading ? '1' : '0'); refreshUI(); };
    box.appendChild(sh);
  }
  if (app.tool === 'gradient') {
    const pick = (label, key, opts) => {
      const row = el('div', 'pp-modes');
      for (const [id, txt, tip] of opts) {
        const b = el('button', 'pp-mode' + (app[key] === id ? ' active' : ''), txt);
        b.title = tip;
        b.onclick = () => { app[key] = id; saveOpt(key, id); refreshUI(); };
        row.appendChild(b);
      }
      box.append(el('span', 'muted', label), row);
    };
    pick('Forme', 'gradKind', [['linear', 'Linéaire', 'D’un côté à l’autre, dans le sens où tu tires'], ['radial', 'Radial', 'En cercle, du point de départ vers l’extérieur']]);
    pick('Rendu', 'gradStyle', [['dither', 'Tramé', 'Seulement tes 2 couleurs, en motif régulier : le style pixel art'], ['steps', 'Paliers', 'Quelques bandes de couleurs intermédiaires'], ['smooth', 'Lisse', 'Mélange continu des 2 couleurs']]);
    if (app.gradStyle === 'steps') {
      const r = el('input');
      Object.assign(r, { type: 'range', min: 2, max: 12, value: app.gradSteps });
      const v = el('span', 'val', String(app.gradSteps));
      r.oninput = () => { app.gradSteps = +r.value; v.textContent = r.value; saveOpt('gradSteps', r.value); };
      const row = el('div', 'size-ctl');
      row.append(r, v);
      box.append(el('span', 'muted', 'Nombre de paliers'), row);
    }
    const c = el('label', 'rcheck');
    c.innerHTML = `<input type="checkbox" ${app.gradKeep ? 'checked' : ''}><span>Seulement sur les pixels déjà dessinés</span>`;
    c.querySelector('input').onchange = (e) => { app.gradKeep = e.target.checked; saveOpt('gradKeep', app.gradKeep ? '1' : '0'); };
    box.appendChild(c);
    box.appendChild(el('p', 'tip', escapeHtml('Tire de la couleur 1 vers la couleur 2 · Maj : angles de 45° · clic droit : couleurs inversées · reste dans la sélection s’il y en a une')));
  }
  if (app.tool === 'wand') {
    const modes = [['part', 'Partie', 'Suit l’ombrage et s’arrête aux contours : un t-shirt avec ses ombres, une chevelure…'], ['object', 'Objet entier', 'Repère le fond et prend tout l’objet ou le personnage cliqué'], ['color', 'Couleur', 'Les pixels de la même couleur (baguette classique)']];
    const row = el('div', 'pp-modes');
    for (const [id, label, tip] of modes) {
      const b = el('button', 'pp-mode' + (app.wandMode === id ? ' active' : ''), label);
      b.title = tip;
      b.onclick = () => { app.wandMode = id; saveOpt('wandMode', id); refreshUI(); };
      row.appendChild(b);
    }
    box.append(el('span', 'muted', 'Mode'), row, el('p', 'tip', escapeHtml(modes.find((m) => m[0] === app.wandMode)[2])));
    const tol = el('input');
    Object.assign(tol, { type: 'range', min: 0, max: 100, value: app.wandTol });
    const tv = el('span', 'val', app.wandTol + ' %');
    tol.oninput = () => { app.wandTol = +tol.value; tv.textContent = tol.value + ' %'; saveOpt('wandTol', tol.value); };
    const tr = el('div', 'size-ctl');
    tr.append(tol, tv);
    box.append(el('span', 'muted', app.wandMode === 'color' ? 'Tolérance' : 'Sensibilité'), tr);
    if (app.wandMode === 'color') {
      const c = el('label', 'rcheck');
      c.innerHTML = `<input type="checkbox" ${app.wandContig ? 'checked' : ''}><span>Zone d’un seul tenant (sinon : cette couleur partout)</span>`;
      c.querySelector('input').onchange = (e) => (app.wandContig = e.target.checked);
      box.appendChild(c);
    }
    const all = el('label', 'rcheck');
    all.innerHTML = `<input type="checkbox" ${app.wandAll ? 'checked' : ''}><span>Analyser tous les calques visibles</span>`;
    all.querySelector('input').onchange = (e) => { app.wandAll = e.target.checked; saveOpt('wandAll', app.wandAll ? '1' : '0'); };
    box.appendChild(all);
  }
}
