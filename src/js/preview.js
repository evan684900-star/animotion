// Aperçu flottant : une petite fenêtre où l'animation tourne en boucle pendant qu'on dessine
import { app, on, store, montageOpen, refreshUI } from './state.js';
import { el, makeCanvas } from './util.js';
import { icon } from './icons.js';
import { drawFrame } from './render.js';

let box = null, canvas = null, raf = 0, at = 0, last = 0, acc = 0, shown = '';
let speed = 1;
let thumbs = new Map(), epoch = 0, forDoc = null;
export const previewOn = () => !!box;

const range = (d) => { const t = app.playTag && d.tags?.find((x) => x.id === app.playTag); return (t && d.tagRange(t)) || [0, d.frames.length - 1]; };
/** Ce dont dépend l'image d'une frame : si rien n'a changé, la miniature gardée est réutilisée */
function keyOf(d, f) {
  if (d.mode !== 'pixel') return epoch + '|' + f.id;
  return (d.epoch || 0) + '|' + canvas.width + '|' + d.layers.map((l) => [l.id, l.visible, l.opacity, l.blend, l.ref, d.stamps.get(d.key(l.id, f.id)) || 0, d.flags.get(d.key(l.id, f.id))].join()).join(';');
}
function fit(d) {
  const k = Math.min(200 / d.width, 160 / d.height), dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(24, Math.round(d.width * k)), h = Math.max(24, Math.round(d.height * k));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    thumbs.clear(); shown = '';
  }
}
function paint(d, i) {
  const f = d.frames[i], key = keyOf(d, f);
  let t = thumbs.get(f.id);
  if (!t || t.key !== key) {
    const c = t?.c || makeCanvas(canvas.width, canvas.height), x = c.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, c.width, c.height);
    drawFrame(x, d, i, [c.width / d.width, 0, 0, c.height / d.height, 0, 0], undefined, false, true);
    if (thumbs.size > 240) thumbs.clear();
    thumbs.set(f.id, (t = { key, c }));
    shown = '';
  }
  if (shown === f.id) return;
  const x = canvas.getContext('2d');
  x.clearRect(0, 0, canvas.width, canvas.height);
  x.drawImage(t.c, 0, 0);
  shown = f.id;
}
function tick(now) {
  raf = requestAnimationFrame(tick);
  const d = app.doc;
  if (!d || montageOpen() || !box.offsetParent) { last = now; return; }
  if (forDoc !== d) { forDoc = d; thumbs.clear(); shown = ''; at = 0; }
  fit(d);
  const [a, b] = range(d);
  if (at < a || at > b) at = a;
  acc += Math.min(500, now - last) * speed;
  last = now;
  for (let g = 0; g < 60 && acc >= d.duration(at); g++) { acc -= d.duration(at); at = at >= b ? a : at + 1; }
  paint(d, at);
}
export function previewFrame() { return at; }

function build() {
  box = el('div', 'pv-box');
  const head = el('div', 'pv-head', '<span>Aperçu</span>');
  const sp = el('button', 'mini-btn pv-speed');
  sp.title = 'Vitesse de l’aperçu (l’animation ne change pas)';
  const label = () => { sp.textContent = { 0.25: '×¼', 0.5: '×½', 1: '×1', 2: '×2' }[speed]; };
  sp.onclick = () => { speed = { 1: 2, 2: 0.25, 0.25: 0.5, 0.5: 1 }[speed]; label(); };
  label();
  const x = el('button', 'icon-btn', icon('close', 13));
  x.title = 'Fermer';
  x.onclick = () => togglePreview(false);
  head.append(sp, x);
  canvas = el('canvas');
  box.append(head, canvas);
  const stage = document.getElementById('stage');
  stage.appendChild(box);
  const place = (l, t) => {
    const r = stage.getBoundingClientRect();
    box.style.left = Math.max(4, Math.min(r.width - box.offsetWidth - 4, l)) + 'px';
    box.style.top = Math.max(4, Math.min(r.height - box.offsetHeight - 4, t)) + 'px';
    box.style.right = box.style.bottom = 'auto';
  };
  // on déplace la fenêtre par son titre
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    head.setPointerCapture(e.pointerId);
    const x0 = e.clientX - box.offsetLeft, y0 = e.clientY - box.offsetTop;
    const mv = (ev) => place(ev.clientX - x0, ev.clientY - y0);
    const up = () => { head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); };
    head.addEventListener('pointermove', mv);
    head.addEventListener('pointerup', up);
    head.addEventListener('pointercancel', up);
  });
  new ResizeObserver(() => { if (box && box.style.left) place(box.offsetLeft, box.offsetTop); }).observe(stage);
}
export function togglePreview(v = !box) {
  if (v === !!box) return;
  if (v) {
    build();
    last = performance.now();
    raf = requestAnimationFrame(tick);
  } else {
    cancelAnimationFrame(raf);
    box.remove();
    box = canvas = null;
    thumbs.clear();
    shown = '';
    forDoc = null;
  }
  store('preview', v);
  refreshUI();
}
export function initPreview() {
  on('ui', () => { epoch++; }); // mode Dessin : toute modification rafraîchit les miniatures
  if (store('preview')) togglePreview(true);
}
