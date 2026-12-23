// Interpolation automatique (mode Dessin) : les images intermédiaires entre deux frames clés
import { app, refreshUI } from './state.js';
import { structural } from './history.js';
import { requestRender } from './view.js';
import { form, toast } from './dialogs.js';
import { newId } from './doc.js';
import { hexToRgba } from './util.js';

export const EASINGS = {
  linear: (t) => t,
  inout: (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  in: (t) => t * t,
  out: (t) => 1 - (1 - t) * (1 - t),
};

/** Ré-échantillonne un tracé en n points répartis régulièrement le long de sa longueur (les valeurs en plus, comme la pression, suivent) */
function resample(pts, n, extra = null) {
  if (pts.length === n) return { pts: pts.map((p) => [...p]), extra: extra ? [...extra] : null };
  if (pts.length === 1) return { pts: Array.from({ length: n }, () => [...pts[0]]), extra: extra ? Array(n).fill(extra[0]) : null };
  const L = [0];
  for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = L[L.length - 1] || 1, out = [], ex = extra ? [] : null;
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    while (j < pts.length - 2 && L[j + 1] < s) j++;
    const seg = L[j + 1] - L[j] || 1, t = Math.max(0, Math.min(1, (s - L[j]) / seg));
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * t, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * t]);
    if (ex) ex.push(extra[j] + (extra[j + 1] - extra[j]) * t);
  }
  return { pts: out, extra: ex };
}
const lerp = (a, b, t) => a + (b - a) * t;
function lerpColor(a, b, t) {
  if (!a || !b || a === b || !/^#[0-9a-f]{6}/i.test(a) || !/^#[0-9a-f]{6}/i.test(b)) return t < 0.5 ? a : b;
  const A = hexToRgba(a), B = hexToRgba(b);
  return '#' + [0, 1, 2].map((i) => Math.round(lerp(A[i], B[i], t)).toString(16).padStart(2, '0')).join('');
}
const R2 = (v) => Math.round(v * 100) / 100;

/** Un trait à mi-chemin (t entre 0 et 1) entre deux versions du même trait */
export function tweenShape(a, b, t) {
  if (a.img || b.img) {
    if (!(a.img && b.img && a.img === b.img && a.pts.length === 4 && b.pts.length === 4)) return structuredClone(t < 0.5 ? a : b);
    return { ...structuredClone(a), id: newId(), pts: a.pts.map((p, i) => [R2(lerp(p[0], b.pts[i][0], t)), R2(lerp(p[1], b.pts[i][1], t))]) };
  }
  const n = Math.max(a.pts.length, b.pts.length);
  const ra = resample(a.pts, n, a.pw), rb = resample(b.pts, n, b.pw);
  const s = {
    ...structuredClone(t < 0.5 ? a : b),
    id: newId(),
    pts: ra.pts.map((p, i) => [R2(lerp(p[0], rb.pts[i][0], t)), R2(lerp(p[1], rb.pts[i][1], t))]),
    width: R2(lerp(a.width || 0, b.width || 0, t)),
    stroke: lerpColor(a.stroke, b.stroke, t),
    fill: a.fill && b.fill ? lerpColor(a.fill, b.fill, t) : t < 0.5 ? a.fill : b.fill,
    smooth: a.smooth || b.smooth,
  };
  if (ra.extra || rb.extra) {
    const pa = ra.extra || Array(n).fill(0.5), pb = rb.extra || Array(n).fill(0.5);
    s.pw = pa.map((v, i) => Math.round(lerp(v, pb[i], t) * 100) / 100);
  } else delete s.pw;
  return s;
}

/** Associe les traits de deux frames : même identifiant d'abord (frame dupliquée), puis dans l'ordre */
function pairShapes(A, B) {
  const pairs = [], usedB = new Set(), restA = [];
  for (const a of A) {
    const b = B.find((x) => x.id === a.id);
    if (b) { pairs.push([a, b]); usedB.add(b); } else restA.push(a);
  }
  const restB = B.filter((b) => !usedB.has(b));
  const k = Math.min(restA.length, restB.length);
  for (let i = 0; i < k; i++) pairs.push([restA[i], restB[i]]);
  return { pairs, onlyA: restA.slice(k), onlyB: restB.slice(k) };
}

/**
 * Crée `count` images intermédiaires entre les frames `from` et `to` (numéros à partir de 0), sur tous les calques.
 * Les frames déjà entre les deux sont remplacées. Renvoie le nombre de frames créées.
 */
export function interpolate(from, to, count = 3, easing = 'inout') {
  const d = app.doc;
  if (!d || d.mode !== 'vector') return 0;
  if (from > to) [from, to] = [to, from];
  if (from === to || count < 1) return 0;
  const ease = EASINGS[easing] || EASINGS.linear;
  const F0 = d.frames[from], F1 = d.frames[to];
  const ok = structural(() => {
    // on retire les frames qui étaient entre les deux images clés
    for (const f of d.frames.slice(from + 1, to)) d.removeCels({ frameId: f.id });
    d.frames.splice(from + 1, to - from - 1);
    const made = [];
    for (let k = 1; k <= count; k++) {
      const t = ease(k / (count + 1)), f = d.makeFrame(F0.duration);
      for (const l of d.layers) {
        const A = d.cels.get(d.key(l.id, F0.id))?.shapes || [], B = d.cels.get(d.key(l.id, F1.id))?.shapes || [];
        if (!A.length && !B.length) continue;
        const { pairs, onlyA, onlyB } = pairShapes(A, B);
        const shapes = pairs.map(([a, b]) => tweenShape(a, b, t));
        // un trait qui n'existe que d'un côté reste jusqu'à la moitié (ou apparaît à partir de la moitié)
        if (t < 0.5) shapes.push(...onlyA.map((s) => ({ ...structuredClone(s), id: newId() })));
        else shapes.push(...onlyB.map((s) => ({ ...structuredClone(s), id: newId() })));
        if (shapes.length) d.getCel(l.id, f.id).shapes = shapes;
      }
      made.push(f);
    }
    d.frames.splice(from + 1, 0, ...made);
    d.updateAllFlags?.();
    app.frameIndex = from;
  });
  if (ok) { requestRender(); refreshUI(); }
  return ok ? count : 0;
}

export async function interpolateDialog(fi = app.frameIndex) {
  const d = app.doc;
  if (!d) return;
  if (d.mode !== 'vector') return toast('L’interpolation marche en mode Dessin (les traits peuvent se transformer en douceur)', 'warn', 4000);
  if (d.frames.length < 2) return toast('Il faut deux frames clés : duplique ta frame (Maj+N), modifie la copie, puis interpole', 'warn', 5000);
  const a = Math.min(fi, d.frames.length - 2), b = a + 1;
  const r = await form('Interpoler entre deux frames', [
    { name: 'from', label: 'Frame clé de départ', type: 'number', value: a + 1, min: 1, max: d.frames.length },
    { name: 'to', label: 'Frame clé d’arrivée', type: 'number', value: b + 1, min: 1, max: d.frames.length },
    { name: 'count', label: 'Images intermédiaires à créer', type: 'number', value: 3, min: 1, max: 60, hint: 'Les frames qui sont déjà entre les deux images clés sont remplacées' },
    { name: 'easing', label: 'Mouvement', type: 'select', value: 'inout', options: [['inout', 'Doux (démarre et s’arrête en douceur)'], ['linear', 'Régulier'], ['in', 'Accélère'], ['out', 'Ralentit']] },
  ], 'Interpoler');
  if (!r) return;
  const n = interpolate((r.from || 1) - 1, (r.to || 2) - 1, Math.max(1, Math.min(60, r.count || 3)), r.easing);
  toast(n ? `${n} images intermédiaires créées · Ctrl+Z pour annuler` : 'Choisis deux frames différentes', n ? 'ok' : 'warn', 4000);
}
