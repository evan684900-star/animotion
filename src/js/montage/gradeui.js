// Mode Montage : panneaux d'étalonnage du clip (réglages, HSL, courbes, roues chromatiques, LUT)
import { M } from './model.js';
import { GRADE, HSL_COLORS, curveTable, parseCube, addLut, gradeSupported } from './grade.js';
import { el, escapeHtml } from '../util.js';
import { icon } from '../icons.js';
import { openFile } from '../platform.js';
import { toast } from '../dialogs.js';

let hslSel = 0, curveCh = 'rgb';

export function gradeUI(c, h) {
  const { section, slider, select, button, redraw, done, render } = h;
  const G = () => (c.grade ||= GRADE());
  const val = (k) => () => c.grade?.[k] ?? 0;
  const put = (k) => (v) => (G()[k] = v);
  if (!gradeSupported()) {
    const s = section('Étalonnage', false);
    s.appendChild(el('p', 'mt-tip', 'L’étalonnage avancé demande WebGL2, indisponible sur ce PC.'));
    return;
  }

  // --- Lumière, couleur, détails
  const l = section('Lumière et exposition', false);
  slider(l, 'Exposition', val('exposure'), put('exposure'), -100, 100, 1);
  slider(l, 'Hautes lumières', val('highlights'), put('highlights'), -100, 100, 1);
  slider(l, 'Ombres', val('shadows'), put('shadows'), -100, 100, 1);
  slider(l, 'Blancs', val('whites'), put('whites'), -100, 100, 1);
  slider(l, 'Noirs', val('blacks'), put('blacks'), -100, 100, 1);
  const co = section('Couleur (température, vibrance)', false);
  slider(co, 'Température', val('temperature'), put('temperature'), -100, 100, 1);
  slider(co, 'Teinte (vert ↔ magenta)', val('tint'), put('tint'), -100, 100, 1);
  slider(co, 'Vibrance', val('vibrance'), put('vibrance'), -100, 100, 1);
  const d = section('Détails et optique', false);
  slider(d, 'Netteté', val('sharpen'), put('sharpen'), 0, 100, 1);
  slider(d, 'Clarté (structure)', val('clarity'), put('clarity'), -100, 100, 1);
  slider(d, 'Grain', val('grain'), put('grain'), 0, 100, 1);
  slider(d, 'Vignettage', val('vignette'), put('vignette'), -100, 100, 1);
  slider(d, 'Aberration chromatique', val('aberration'), put('aberration'), 0, 100, 1);

  // --- HSL : 8 plages de couleur
  const hs = section('HSL (8 couleurs)', false);
  const chips = el('div', 'gr-chips');
  HSL_COLORS.forEach(([name, , col], i) => {
    const b = el('button', 'gr-chip' + (i === hslSel ? ' active' : ''));
    b.style.background = col;
    b.title = name;
    b.onclick = () => { hslSel = i; render(); };
    chips.appendChild(b);
  });
  hs.appendChild(chips);
  hs.appendChild(el('p', 'mt-insp-sub', `Couleur : <b>${HSL_COLORS[hslSel][0]}</b>`));
  const hv = (j) => () => c.grade?.hsl?.[hslSel]?.[j] ?? 0;
  const hp = (j) => (v) => { G().hsl[hslSel][j] = v; };
  slider(hs, 'Teinte', hv(0), hp(0), -40, 40, 1, '°');
  slider(hs, 'Saturation', hv(1), hp(1), -100, 100, 1);
  slider(hs, 'Luminance', hv(2), hp(2), -100, 100, 1);

  // --- Courbes
  const cu = section('Courbes', false);
  const tabs = el('div', 'gr-tabs');
  for (const [k, lab, col] of [['rgb', 'RVB', '#dbe6f7'], ['r', 'Rouge', '#ff5a5a'], ['g', 'Vert', '#4fdc7a'], ['b', 'Bleu', '#5a8dff']]) {
    const b = el('button', 'gr-tab' + (k === curveCh ? ' active' : ''), lab);
    b.style.setProperty('--c', col);
    b.onclick = () => { curveCh = k; render(); };
    tabs.appendChild(b);
  }
  cu.append(tabs, curveEditor(c, G, redraw, done));
  cu.appendChild(el('p', 'mt-tip', 'Clique pour ajouter un point, glisse pour le déplacer, double-clic pour le retirer.'));

  // --- Roues chromatiques
  const wh = section('Roues chromatiques', false);
  const row = el('div', 'gr-wheels');
  for (const [k, lab] of [['lift', 'Ombres'], ['gamma', 'Tons moyens'], ['gain', 'Hautes lumières']]) row.appendChild(wheel(c, G, k, lab, redraw, done));
  wh.appendChild(row);
  button(wh, 'Réinitialiser les roues', () => { if (c.grade) c.grade.wheels = GRADE().wheels; done(); render(); });

  // --- LUT
  const lu = section('LUT (.cube)', false);
  const luts = M.project.luts || {};
  select(lu, 'LUT', [['', 'Aucune'], ...Object.entries(luts).map(([id, x]) => [id, x.name])], () => c.grade?.lut || '', (v) => { G().lut = v || null; }, true);
  if (c.grade?.lut) slider(lu, 'Intensité', () => c.grade.lutAmount ?? 100, (v) => (G().lutAmount = v), 0, 100, 1, '%');
  button(lu, `${icon('open', 14)} Importer un fichier .cube`, async () => {
    const f = await openFile([{ name: 'LUT 3D', extensions: ['cube'] }]);
    if (!f) return;
    try {
      const parsed = parseCube(new TextDecoder().decode(f.bytes));
      const id = addLut(f.name.replace(/\.cube$/i, ''), parsed);
      G().lut = id;
      done();
      render();
      toast(`LUT « ${f.name} » appliquée (${parsed.size}³)`, 'ok');
    } catch (e) {
      toast('LUT illisible : ' + (e.message || e), 'error', 6000);
    }
  });
  button(lu, 'Tout réinitialiser (étalonnage)', () => { delete c.grade; done(); render(); });
}

// ---------------------------------------------------------- éditeur de courbes
function curveEditor(c, G, redraw, done) {
  const S = 220, cv = el('canvas', 'gr-curve');
  cv.width = cv.height = S;
  const pts = () => c.grade?.curves?.[curveCh] || [[0, 0], [1, 1]];
  const col = { rgb: '#dbe6f7', r: '#ff5a5a', g: '#4fdc7a', b: '#5a8dff' }[curveCh];
  const paint = () => {
    const x = cv.getContext('2d');
    x.fillStyle = '#05070b';
    x.fillRect(0, 0, S, S);
    x.strokeStyle = '#1a2231';
    x.lineWidth = 1;
    for (let i = 1; i < 4; i++) { x.beginPath(); x.moveTo((i * S) / 4, 0); x.lineTo((i * S) / 4, S); x.moveTo(0, (i * S) / 4); x.lineTo(S, (i * S) / 4); x.stroke(); }
    x.strokeStyle = '#263049';
    x.beginPath(); x.moveTo(0, S); x.lineTo(S, 0); x.stroke();
    const t = curveTable(pts());
    x.strokeStyle = col;
    x.lineWidth = 2;
    x.beginPath();
    for (let i = 0; i < 256; i++) { const px = (i / 255) * S, py = S - t[i] * S; i ? x.lineTo(px, py) : x.moveTo(px, py); }
    x.stroke();
    x.fillStyle = col;
    for (const [a, b] of pts()) { x.beginPath(); x.arc(a * S, S - b * S, 5, 0, Math.PI * 2); x.fill(); }
  };
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))]; };
  let drag = -1;
  cv.onpointerdown = (e) => {
    const [x, y] = pos(e);
    const list = pts().map((p) => [...p]);
    let i = list.findIndex(([a, b]) => Math.hypot(a - x, b - y) < 0.05);
    if (i < 0) { list.push([x, y]); list.sort((a, b) => a[0] - b[0]); i = list.findIndex((p) => p[0] === x && p[1] === y); }
    G().curves[curveCh] = list;
    drag = i;
    cv.setPointerCapture(e.pointerId);
    paint();
    redraw();
  };
  cv.onpointermove = (e) => {
    if (drag < 0) return;
    const list = G().curves[curveCh];
    const [x, y] = pos(e);
    const lo = drag > 0 ? list[drag - 1][0] + 0.01 : 0, hi = drag < list.length - 1 ? list[drag + 1][0] - 0.01 : 1;
    list[drag] = [drag === 0 ? Math.min(x, hi) : drag === list.length - 1 ? Math.max(x, lo) : Math.max(lo, Math.min(hi, x)), y];
    paint();
    redraw();
  };
  cv.onpointerup = () => { if (drag >= 0) { drag = -1; done(); } };
  cv.ondblclick = (e) => {
    const [x, y] = pos(e);
    const list = G().curves[curveCh];
    const i = list.findIndex(([a, b]) => Math.hypot(a - x, b - y) < 0.05);
    if (i > 0 && i < list.length - 1) { list.splice(i, 1); paint(); redraw(); done(); }
    else if (list.length === 2 || i === 0 || i === list.length - 1) { G().curves[curveCh] = [[0, 0], [1, 1]]; paint(); redraw(); done(); }
  };
  paint();
  return cv;
}

// ---------------------------------------------------------- roue chromatique
function wheel(c, G, key, label, redraw, done) {
  const box = el('div', 'gr-wheel');
  const S = 84, cv = el('canvas');
  cv.width = cv.height = S;
  const get = () => c.grade?.wheels?.[key] || { x: 0, y: 0, l: 0 };
  const paint = () => {
    const x = cv.getContext('2d');
    x.clearRect(0, 0, S, S);
    const r = S / 2 - 3;
    for (let a = 0; a < 360; a += 3) {
      x.fillStyle = `hsl(${-a + 0},90%,55%)`;
      x.beginPath();
      x.moveTo(S / 2, S / 2);
      x.arc(S / 2, S / 2, r, (a * Math.PI) / 180, ((a + 4) * Math.PI) / 180);
      x.fill();
    }
    const g = x.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, r);
    g.addColorStop(0, 'rgba(40,40,48,1)');
    g.addColorStop(1, 'rgba(40,40,48,0)');
    x.fillStyle = g;
    x.beginPath(); x.arc(S / 2, S / 2, r, 0, Math.PI * 2); x.fill();
    const w = get();
    x.strokeStyle = '#fff';
    x.lineWidth = 2;
    x.beginPath(); x.arc(S / 2 + w.x * r, S / 2 - w.y * r, 5, 0, Math.PI * 2); x.stroke();
  };
  const set = (e) => {
    const rc = cv.getBoundingClientRect(), r = rc.width / 2 - 3;
    let x = (e.clientX - rc.left - rc.width / 2) / r, y = -(e.clientY - rc.top - rc.height / 2) / r;
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    Object.assign(G().wheels[key], { x, y });
    paint();
    redraw();
  };
  let on = false;
  cv.onpointerdown = (e) => { on = true; cv.setPointerCapture(e.pointerId); set(e); };
  cv.onpointermove = (e) => on && set(e);
  cv.onpointerup = () => { if (on) { on = false; done(); } };
  cv.ondblclick = () => { Object.assign(G().wheels[key], { x: 0, y: 0 }); paint(); redraw(); done(); };
  const lum = el('input');
  Object.assign(lum, { type: 'range', min: -100, max: 100, step: 1, value: Math.round((get().l || 0) * 100) });
  lum.title = 'Luminosité de la plage';
  lum.oninput = () => { G().wheels[key].l = +lum.value / 100; redraw(); };
  lum.onchange = done;
  paint();
  box.append(cv, el('span', null, escapeHtml(label)), lum);
  return box;
}
