import { app, on } from './state.js';
import { openLayerMenu, openFrameMenu, openTagMenu } from './canvasmenu.js';
import { el, escapeHtml } from './util.js';
import { icon } from './icons.js';
import * as A from './actions.js';
import { layout, setLayout, makeResizer } from './layout.js';
import { moveFrameTo, moveLayerTo, soloLayer } from './plus.js';

const root = el('div', 'tl-inner');
root.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0';
document.getElementById('timeline').appendChild(root);

function btn(ic, title, fn, cls = '') {
  const b = el('button', 'icon-btn ' + cls, icon(ic, 16));
  b.title = title;
  b.onclick = fn;
  return b;
}

/**
 * Glisser une frame (son numéro) ou un calque (son nom) pour le ranger ailleurs. Souris suivie à la main :
 * le glisser-déposer du navigateur est réservé aux fichiers qu'on lâche sur la fenêtre.
 */
let dragged = false;
function sortable(node, axis, index, sel, drop) {
  node.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('button, input, .rz-lname')) return;
    const x0 = e.clientX, y0 = e.clientY;
    let target = null, over = null;
    dragged = false;
    const clear = () => over?.classList.remove('drop-before', 'drop-after');
    const move = (ev) => {
      if (!dragged && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      dragged = true;
      root.classList.add('sorting');
      node.classList.add('dragging');
      clear();
      over = null; target = null;
      for (const n of root.querySelectorAll(sel)) {
        const r = n.getBoundingClientRect(), p = axis === 'x' ? ev.clientX : ev.clientY, a = axis === 'x' ? r.left : r.top, b = axis === 'x' ? r.right : r.bottom;
        if (p < a || p >= b) continue;
        const after = p > (a + b) / 2, i = Number(axis === 'x' ? n.dataset.f : n.dataset.l);
        over = n;
        n.classList.add(after ? 'drop-after' : 'drop-before');
        // calques : la liste affiche le dernier en haut, « après » veut dire en dessous
        const slot = axis === 'x' ? (after ? i + 1 : i) : (after ? i : i + 1);
        target = slot > index ? slot - 1 : slot;
        break;
      }
    };
    const end = (ev) => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      root.classList.remove('sorting');
      node.classList.remove('dragging');
      clear();
      if (dragged && target != null && ev.type === 'pointerup') drop(index, target);
      setTimeout(() => { dragged = false; }); // le clic qui suit le lâcher ne compte pas
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
  });
}

// Sur un gros projet (des milliers de cases), reconstruire toute la timeline à chaque coup de crayon
// coûtait jusqu'à 0,2 s : on ne la reconstruit que si sa structure change, sinon on met à jour l'essentiel.
let built = null;
function structKey(d) {
  return JSON.stringify([
    d.mode, d.fps, app.allLayers, app.playing, app.playMode, app.onion.enabled, app.playTag, layout.cell, document.documentElement.lang,
    d.layers.map((l) => [l.id, l.name, l.visible, l.locked, l.opacity, l.ref, l.blend]),
    d.frames.map((f) => [f.id, f.duration]),
    (d.tags || []).map((t) => [t.id, t.name, t.color, t.from, t.to]),
  ]);
}
function lightUpdate(d) {
  const b = built;
  // calque actuel
  for (const [li, tr] of b.rows) {
    tr.classList.toggle('cur', li === app.layerIndex && !(app.allLayers && d.mode === 'pixel'));
    tr.classList.toggle('cur-soft', li === app.layerIndex && app.allLayers && d.mode === 'pixel');
  }
  // cases dessinées ou vides (seules celles qui ont changé sont touchées)
  for (const [l, tds] of b.cells) d.frames.forEach((f, i) => { const has = d.hasContent(l.id, f.id); if (tds[i] && tds[i].classList.contains('has') !== has) tds[i].classList.toggle('has', has); });
  if (b.allCells) d.frames.forEach((f, i) => { const has = d.layers.some((l) => l.visible && d.hasContent(l.id, f.id)); if (b.allCells[i].classList.contains('has') !== has) b.allCells[i].classList.toggle('has', has); });
  updateCurrent();
}

function render() {
  const d = app.doc;
  if (!d) {
    root.innerHTML = '';
    built = null;
    return;
  }
  const key = structKey(d);
  if (built && built.doc === d && built.key === key && root.querySelector('table.tl')) return lightUpdate(d);
  built = { doc: d, key, rows: [], cells: [], allCells: null };
  const oldScroll = root.querySelector('.tl-scroll');
  const sl = oldScroll?.scrollLeft || 0, st = oldScroll?.scrollTop || 0;
  root.innerHTML = '';

  // --- barre de contrôle
  const c = el('div', 'tl-controls');
  c.append(
    btn('first', 'Première frame', () => A.setFrame(0)),
    btn('prev', 'Frame précédente (,)', () => A.setFrame(app.frameIndex - 1)),
    btn(app.playing ? 'pause' : 'play', 'Lecture / pause (Entrée)', A.togglePlay, 'play' + (app.playing ? ' on' : '')),
    btn('next', 'Frame suivante (.)', () => A.setFrame(app.frameIndex + 1)),
    btn('last', 'Dernière frame', () => A.setFrame(d.frames.length - 1)),
    el('span', 'tl-sep'),
    btn('plus', 'Nouvelle frame (N)', A.addFrame),
    btn('dup', 'Dupliquer la frame (Maj+N)', A.duplicateFrame),
    btn('trash', 'Supprimer la frame', A.deleteFrame),
    el('span', 'tl-sep'),
    btn('onion', 'Pelure d’oignon (U)', A.toggleOnion, app.onion.enabled ? 'on' : ''),
    btn('loop', { loop: 'Mode : boucle', pingpong: 'Mode : ping-pong', once: 'Mode : une fois' }[app.playMode] + ' (cliquer pour changer)', () => {
      app.playMode = { loop: 'pingpong', pingpong: 'once', once: 'loop' }[app.playMode];
      render();
    }, app.playMode !== 'loop' ? 'on' : ''),
  );
  const fps = el('label', 'tl-fps');
  const fi = el('input');
  Object.assign(fi, { type: 'number', min: 1, max: 60, value: d.fps });
  fi.onchange = () => A.setFps(Number(fi.value));
  fps.append(fi, el('span', null, 'FPS'));
  const info = el('span', 'tl-info', `Frame <b>${app.frameIndex + 1}</b> / ${d.frames.length} · ${Math.round(d.duration(app.frameIndex))} ms`);
  info.classList.add('tl-frameinfo');
  const zoom = el('label', 'tl-zoom');
  zoom.title = 'Largeur des frames (Ctrl+molette sur la timeline)';
  const zr = el('input');
  Object.assign(zr, { type: 'range', min: 16, max: 90, value: layout.cell });
  zr.oninput = () => {
    layout.cell = Number(zr.value);
    document.documentElement.style.setProperty('--cell-w', layout.cell + 'px');
  };
  zr.onchange = () => setLayout('cell', Number(zr.value));
  zoom.innerHTML = icon('zoomIn', 15);
  zoom.appendChild(zr);
  c.append(el('span', 'grow'), zoom, info, fps);
  root.appendChild(c);

  // --- grille calques × frames
  const scroll = el('div', 'tl-scroll');
  const table = el('table', 'tl');
  const thead = el('thead');
  const hr = el('tr');
  const corner = el('th', 'lname corner');
  const addL = el('button', 'mini-btn', icon('layerAdd', 14) + ' Calque');
  addL.onclick = A.addLayer;
  const ci = el('div', 'lname-inner');
  ci.appendChild(addL);
  corner.appendChild(ci);
  const rz = el('div', 'rz-lname');
  makeResizer(rz, 'lname', 'x', 1);
  corner.appendChild(rz);
  hr.appendChild(corner);
  d.frames.forEach((f, i) => {
    const th = el('th', 'fnum' + (i === app.frameIndex ? ' cur' : '') + (f.duration ? ' timed' : ''), String(i + 1));
    th.dataset.f = i;
    th.title = `Frame ${i + 1} — ${Math.round(d.duration(i))} ms (double-clic : durée · glisser : changer l’ordre)`;
    th.onclick = () => dragged || A.setFrame(i);
    sortable(th, 'x', i, 'th.fnum[data-f]', moveFrameTo);
    th.ondblclick = () => A.setFrameDuration(i);
    th.oncontextmenu = (e) => { e.preventDefault(); openFrameMenu(e, i); };
    hr.appendChild(th);
  });
  const plusTh = el('th', 'fnum add');
  const plus = el('button', 'mini-btn', icon('plus', 14));
  plus.title = 'Ajouter une frame à la fin';
  plus.onclick = () => {
    A.setFrame(d.frames.length - 1);
    A.addFrame();
  };
  plusTh.appendChild(plus);
  hr.appendChild(plusTh);
  // tags d'animation : des bandes de couleur au-dessus des numéros de frames (rangées si elles se chevauchent)
  tagLanes(d).forEach((lane, li) => {
    const tr = el('tr', 'tag-row');
    const lead = el('th', 'lname tag-lead');
    lead.innerHTML = `<div class="lname-inner">${li ? '' : '<span class="tag-title">Tags</span>'}</div>`;
    tr.appendChild(lead);
    let i = 0;
    for (const { t, a, b } of lane) {
      for (; i < a; i++) tr.appendChild(el('th', 'tag-gap'));
      const th = el('th', 'tag-cell');
      th.colSpan = b - a + 1;
      const bar = el('button', 'tag-bar' + (app.playTag === t.id ? ' on' : ''), `<span>${escapeHtml(t.name)}</span>`);
      bar.style.setProperty('--tag', t.color);
      bar.title = `${t.name} — frames ${a + 1} à ${b + 1} · clic : lire en boucle (re-clic : tout lire) · double-clic : modifier · clic droit : options`;
      bar.onclick = () => A.selectTag(t.id);
      bar.ondblclick = () => A.tagDialog(t.id);
      bar.oncontextmenu = (e) => { e.preventDefault(); openTagMenu(e, t); };
      th.appendChild(bar);
      tr.appendChild(th);
      i = b + 1;
    }
    for (; i < d.frames.length + 1; i++) tr.appendChild(el('th', 'tag-gap'));
    thead.appendChild(tr);
  });
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = el('tbody');
  if (d.mode === 'pixel' && (d.layers.length > 1 || app.allLayers)) {
    // calque « Tout » : pour déplacer une zone sans savoir sur quel calque elle est
    const tr = el('tr', 'all-row' + (app.allLayers ? ' cur' : ''));
    const name = el('td', 'lname');
    const inner = el('div', 'lname-inner');
    const ic = el('span', 'all-ic', icon('layers', 14));
    const label = el('span', 'lname-text', 'Tout');
    inner.append(ic, label, el('span', 'lop', 'tous les calques'));
    name.appendChild(inner);
    name.title = 'Sélectionner et déplacer sur tous les calques visibles à la fois (les calques verrouillés ne bougent pas)';
    name.onclick = () => A.setAllLayers(true);
    tr.appendChild(name);
    built.allCells = [];
    d.frames.forEach((f, fi2) => {
      const has = d.layers.some((l) => l.visible && d.hasContent(l.id, f.id));
      const td = el('td', 'cell' + (fi2 === app.frameIndex ? ' col' : '') + (has ? ' has' : ''));
      td.dataset.f = fi2;
      built.allCells.push(td);
      td.onclick = () => { A.setAllLayers(true); A.setFrame(fi2); };
      tr.appendChild(td);
    });
    tr.appendChild(el('td', 'cell pad'));
    tbody.appendChild(tr);
  }
  for (let li = d.layers.length - 1; li >= 0; li--) {
    const l = d.layers[li];
    const tr = el('tr', li === app.layerIndex ? (app.allLayers && d.mode === 'pixel' ? 'cur-soft' : 'cur') : '');
    built.rows.push([li, tr]);
    const tds = [];
    built.cells.push([l, tds]);
    const name = el('td', 'lname');
    const eye = btn(l.visible ? 'eye' : 'eyeOff', 'Afficher / masquer (Alt : seulement ce calque)', (e) => {
      e.stopPropagation();
      if (e.altKey) soloLayer(li);
      else A.toggleLayerProp(li, 'visible');
    }, l.visible ? '' : 'dim');
    const lock = btn(l.locked ? 'lock' : 'unlock', 'Verrouiller / déverrouiller', (e) => {
      e.stopPropagation();
      A.toggleLayerProp(li, 'locked');
    }, l.locked ? 'on' : 'dim');
    const label = el('span', 'lname-text', escapeHtml(l.name));
    label.title = 'Double-clic pour renommer';
    label.ondblclick = () => A.renameLayer(li);
    const op = el('span', 'lop', (l.ref ? '<i class="lref" title="Calque de référence : visible pour dessiner, jamais exporté">réf.</i>' : '') + (l.opacity < 1 ? Math.round(l.opacity * 100) + '%' : ''));
    const inner = el('div', 'lname-inner');
    inner.append(eye, lock, label, op);
    name.appendChild(inner);
    name.dataset.l = li;
    name.onclick = () => dragged || A.setLayer(li);
    sortable(name, 'y', li, 'td.lname[data-l]', moveLayerTo);
    name.oncontextmenu = (e) => { e.preventDefault(); openLayerMenu(e, li); };
    tr.appendChild(name);
    d.frames.forEach((f, fi2) => {
      const td = el('td', 'cell' + (fi2 === app.frameIndex ? ' col' : '') + (d.hasContent(l.id, f.id) ? ' has' : ''));
      td.dataset.f = fi2;
      tds.push(td);
      td.onclick = () => {
        A.setLayer(li);
        A.setFrame(fi2);
      };
      td.oncontextmenu = (e) => { e.preventDefault(); A.setLayer(li); openFrameMenu(e, fi2); };
      tr.appendChild(td);
    });
    tr.appendChild(el('td', 'cell pad'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroll.appendChild(table);
  root.appendChild(scroll);
  scroll.scrollLeft = sl;
  scroll.scrollTop = st;
  ensureVisible();
}

/** Tags rangés en lignes : deux tags qui se chevauchent vont sur deux lignes différentes */
function tagLanes(d) {
  const items = (d.tags || []).map((t) => { const r = d.tagRange(t); return r && { t, a: r[0], b: r[1] }; }).filter(Boolean).sort((x, y) => x.a - y.a);
  const lanes = [];
  for (const it of items) {
    const lane = lanes.find((l) => l[l.length - 1].b < it.a);
    if (lane) lane.push(it);
    else lanes.push([it]);
  }
  return lanes;
}

function ensureVisible() {
  const scroll = root.querySelector('.tl-scroll');
  const th = root.querySelector(`th.fnum[data-f="${app.frameIndex}"]`);
  if (!scroll || !th) return;
  const nameW = root.querySelector('th.lname')?.offsetWidth || 0;
  const left = th.offsetLeft - nameW, right = th.offsetLeft + th.offsetWidth;
  if (left < scroll.scrollLeft) scroll.scrollLeft = left;
  else if (right > scroll.scrollLeft + scroll.clientWidth) scroll.scrollLeft = right - scroll.clientWidth;
}

// Mise à jour légère pendant la lecture
function updateCurrent() {
  root.querySelectorAll('.cur[data-f], .col').forEach((n) => n.classList.remove('cur', 'col'));
  root.querySelectorAll(`th.fnum[data-f="${app.frameIndex}"]`).forEach((n) => n.classList.add('cur'));
  root.querySelectorAll(`td.cell[data-f="${app.frameIndex}"]`).forEach((n) => n.classList.add('col'));
  const info = root.querySelector('.tl-frameinfo');
  if (info) info.innerHTML = `Frame <b>${app.frameIndex + 1}</b> / ${app.doc.frames.length} · ${Math.round(app.doc.duration(app.frameIndex))} ms`;
  ensureVisible();
}

export function initTimeline() {
  root.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setLayout('cell', layout.cell + (e.deltaY < 0 ? 4 : -4));
  }, { passive: false });
  on('ui', render);
  on('frame', updateCurrent);
}
