// Mode Montage : outils « pro » (silences, plans, rythme, ralenti auto de la musique, vidéo à l'envers, groupes, réglages copiés…)
import {
  M, makeClip, makeTrack, TEXT_DEFAULT, clipById, mediaById, trackById, clipsOn, clipEnd, freeStart, commit, emitChange, selectedClips,
  projectDuration, keyAt, addKey, mediaLength, ensureLines, TRANSFORM, ADJUST,
} from './model.js';
import { addMedia, hasData, mediaSource } from './media.js';
import { trackFor } from './edit.js';
import { lib, fastAvailable } from './fastexport.js';
import { streamPCM } from './audiostream.js';
import { seek, range } from './player.js';
import { newId } from '../doc.js';
import { toast, form, progress } from '../dialogs.js';
import { makeCanvas } from '../util.js';
import { tr } from '../i18n.js';
import { logActivity } from '../platform.js';

const SR = 48000;
const EPS = 1e-6;
const locked = (c) => !!trackById(c.track)?.locked;
const editable = () => selectedClips().filter((c) => !locked(c));
/** Clips sur lesquels agir : la sélection, sinon tous ceux sous la tête de lecture */
const under = (ok = () => true) => {
  const s = editable().filter(ok);
  return s.length ? s : M.project.clips.filter((c) => ok(c) && !locked(c) && M.time >= c.start && M.time < clipEnd(c));
};
const need = (list, msg) => { if (!list.length) toast(msg); return list.length > 0; };

// ---------------------------------------------------------- groupes
/** Ajoute à la sélection les clips du même groupe */
export function withGroups(ids) {
  const g = new Set(M.project.clips.filter((c) => c.group && ids.has(c.id)).map((c) => c.group));
  return g.size ? new Set([...ids, ...M.project.clips.filter((c) => g.has(c.group)).map((c) => c.id)]) : ids;
}
export function groupSelected() {
  const list = editable();
  if (list.length < 2) return toast('Sélectionne au moins 2 clips (Maj+clic, ou un cadre à la souris)');
  const id = newId();
  for (const c of list) c.group = id;
  commit();
  toast(tr('{0} clips groupés : ils bougent ensemble').replace('{0}', list.length), 'ok');
}
export function ungroupSelected() {
  const list = editable().filter((c) => c.group);
  if (!need(list, 'Aucun groupe dans la sélection')) return;
  for (const c of list) delete c.group;
  commit();
  toast('Groupe défait');
}

// ---------------------------------------------------------- clips : activer, étiqueter, renommer, déplacer
export function toggleOff() {
  const list = under();
  if (!need(list, 'Sélectionne d’abord un clip')) return;
  const off = !list.every((c) => c.off);
  for (const c of list) { if (off) c.off = true; else delete c.off; }
  commit();
  toast(off ? 'Clip désactivé : ni vu, ni entendu, ni exporté' : 'Clip réactivé');
}
export const TAGS = [['', 'Aucune'], ['#ff4d6d', 'Rouge'], ['#ffa300', 'Orange'], ['#ffec27', 'Jaune'], ['#2fd47a', 'Vert'], ['#29adff', 'Bleu'], ['#c77dff', 'Violet']];
export function tagSelected(color) {
  for (const c of editable()) { if (color) c.tag = color; else delete c.tag; }
  commit();
}
export async function renameClip(c) {
  const v = await form('Renommer le clip', [{ name: 'n', label: 'Nom', type: 'text', value: c.name || '' }], 'Renommer');
  const n = v?.n?.trim();
  if (!n) return;
  c.name = n;
  commit();
}
const collides = (list) => list.some((c) => M.project.clips.some((x) => !list.includes(x) && x.track === c.track && c.start < clipEnd(x) - EPS && clipEnd(c) > x.start + EPS));
/** Déplace la sélection de quelques images ; s'arrête contre les voisins */
export function nudge(frames) {
  const list = editable();
  if (!need(list, 'Sélectionne d’abord un clip')) return;
  const d = Math.max(-Math.min(...list.map((c) => c.start)), frames / M.project.fps);
  if (Math.abs(d) < EPS) return;
  for (const c of list) c.start += d;
  if (collides(list)) {
    for (const c of list) c.start -= d;
    return toast('Un autre clip bloque le passage');
  }
  commit();
}
/** Après un déplacement à plusieurs : repousse l'ensemble tant qu'il chevauche un clip resté en place */
export function settleMoved(list) {
  for (let i = 0; i < 300; i++) {
    let push = 0;
    for (const c of list) for (const x of clipsOn(c.track)) if (!list.includes(x) && c.start < clipEnd(x) - EPS && clipEnd(c) > x.start + EPS) push = Math.max(push, clipEnd(x) - c.start);
    if (push <= EPS) return;
    for (const c of list) c.start += push;
  }
}
/** Échange le clip avec son voisin de la même ligne (dir : -1 avant, 1 après) */
export function swapNeighbour(dir) {
  const c = editable()[0];
  if (!c) return toast('Sélectionne d’abord un clip');
  const list = clipsOn(c.track), i = list.indexOf(c), o = list[i + dir];
  if (!o) return toast('Aucun clip de ce côté');
  const [a, b] = dir > 0 ? [c, o] : [o, c]; // a est à gauche, b à droite
  const gap = b.start - clipEnd(a), s = a.start;
  b.start = s;
  a.start = s + b.duration + gap;
  commit();
}
/** Bouche les trous d'une ligne (ou de toutes) */
export function closeGaps(trackIds = null) {
  let n = 0;
  for (const t of M.project.tracks) {
    if (t.locked || (trackIds && !trackIds.includes(t.id))) continue;
    let end = 0;
    for (const c of clipsOn(t.id)) {
      if (c.start > end + EPS) { c.start = end; n++; }
      end = Math.max(end, clipEnd(c));
    }
  }
  if (!n) return toast('Aucun trou à boucher');
  commit();
  toast('Trous bouchés : les clips s’enchaînent', 'ok');
}
/** Lignes à resserrer : celles de la sélection */
export function closeGapsSelected() {
  const ids = [...new Set(editable().map((c) => c.track))];
  if (!ids.length) return toast('Sélectionne un clip de la ligne à resserrer');
  closeGaps(ids);
}
/** Aller à la coupe, au bord de clip ou au marqueur précédent / suivant */
export function jump(dir) {
  const all = [0, projectDuration(), ...M.project.markers, ...M.project.clips.flatMap((c) => [c.start, clipEnd(c)])].sort((a, b) => a - b);
  const t = dir > 0 ? all.find((x) => x > M.time + 0.005) : all.filter((x) => x < M.time - 0.005).pop();
  if (t !== undefined) seek(t);
}
/** « 1:23.5 », « 83 », « +5 », « -2.5 » → secondes (null si illisible) */
export function parseTime(txt, now = M.time) {
  const s = String(txt).trim().replace(',', '.');
  const m = /^([+-])?(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  const parts = [m[2], m[3]].filter((x) => x !== undefined).map(Number);
  const v = parts.reduce((acc, x) => acc * 60 + x, 0) * (parts.length ? 60 : 1) + +m[4];
  return Math.max(0, m[1] === '+' ? now + v : m[1] === '-' ? now - v : v);
}

// ---------------------------------------------------------- lignes
export function moveTrack(id, dir) {
  const list = M.project.tracks, i = list.findIndex((t) => t.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  commit();
}
export function soloTrack(id) {
  const others = M.project.tracks.filter((t) => t.id !== id), t = trackById(id);
  const on = !(others.every((x) => x.muted) && !t.muted);
  t.muted = false;
  for (const x of others) x.muted = on;
  commit();
  toast(on ? 'On n’entend plus que cette ligne' : 'Toutes les lignes sont de nouveau audibles');
}
export function selectTrack(id) {
  M.sel = new Set(clipsOn(id).map((c) => c.id));
  emitChange('selection');
  emitChange('props');
}
export function selectAfter() {
  M.sel = new Set(M.project.clips.filter((c) => clipEnd(c) > M.time + EPS && !locked(c) && c.start >= M.time - 0.01).map((c) => c.id));
  emitChange('selection');
  emitChange('props');
  if (!M.sel.size) toast('Aucun clip après la tête de lecture');
}

// ---------------------------------------------------------- zone de travail (I / O) et marqueurs nommés
export function setRange(side) {
  const end = projectDuration();
  if (end <= 0) return toast('Le montage est vide : ajoute d’abord des médias');
  const r = range() || { a: 0, b: end };
  if (side === 'a') { r.a = M.time; if (r.b <= r.a + 0.05) r.b = end; } else { r.b = M.time; if (r.a >= r.b - 0.05) r.a = 0; }
  if (r.b - r.a < 0.05) return toast('Place la tête de lecture un peu plus loin');
  M.project.range = { a: +r.a.toFixed(3), b: +r.b.toFixed(3) };
  commit();
}
export function clearRange() {
  if (!M.project.range) return;
  delete M.project.range;
  commit();
  toast('Zone de travail retirée');
}
export function rangeOnSelection() {
  const l = selectedClips();
  if (!need(l, 'Sélectionne d’abord un clip')) return;
  M.project.range = { a: +Math.min(...l.map((c) => c.start)).toFixed(3), b: +Math.max(...l.map(clipEnd)).toFixed(3) };
  commit();
}
export const markerName = (m) => M.project.markerNames?.[String(m)] || '';
export async function renameMarker(m) {
  const v = await form('Nom du marqueur', [{ name: 'n', label: 'Nom', type: 'text', value: markerName(m), hint: 'Il s’affiche sur la timeline et devient le titre du chapitre YouTube' }], 'Renommer');
  if (!v) return;
  const names = { ...M.project.markerNames };
  if (v.n?.trim()) names[String(m)] = v.n.trim().slice(0, 80); else delete names[String(m)];
  M.project.markerNames = names;
  commit();
}
export function removeMarker(m) {
  M.project.markers = M.project.markers.filter((x) => String(x) !== String(m));
  if (M.project.markerNames) delete M.project.markerNames[String(m)];
  commit();
}

// ---------------------------------------------------------- copier les réglages d'un clip sur d'autres
const VISUAL_KEYS = ['transform', 'fit', 'crop', 'adjust', 'filter', 'grade', 'overlay', 'blend', 'chroma', 'animIn', 'animOut', 'animLoop', 'motion', 'mask', 'style'];
const SOUND_KEYS = ['volume', 'fadeIn', 'fadeOut', 'pan'];
const visual = (c) => !['audio', 'effect'].includes(c.type), sound = (c) => ['audio', 'video'].includes(c.type);
export function copyLook() {
  const c = selectedClips()[0];
  if (!c) return toast('Sélectionne d’abord un clip');
  M.look = structuredClone(c);
  toast('Réglages copiés : sélectionne d’autres clips puis Ctrl+Maj+V', 'ok');
}
export function pasteLook() {
  const src = M.look, list = editable().filter((c) => c.id !== src?.id);
  if (!src) return toast('Copie d’abord les réglages d’un clip (Ctrl+Maj+C)');
  if (!need(list, 'Sélectionne les clips qui doivent recevoir ces réglages')) return;
  const put = (c, k) => { if (src[k] === undefined) delete c[k]; else c[k] = structuredClone(src[k]); };
  for (const c of list) {
    if (visual(src) && visual(c)) for (const k of VISUAL_KEYS) put(c, k);
    if (sound(src) && sound(c)) for (const k of SOUND_KEYS) put(c, k);
    if (src.type === 'text' && c.type === 'text') c.text = { ...structuredClone(src.text), content: c.text.content, counter: c.text.counter };
    if (src.type === 'effect' && c.type === 'effect') c.effect = { ...src.effect };
    c.fadeIn = Math.min(c.fadeIn, c.duration / 2);
    c.fadeOut = Math.min(c.fadeOut, c.duration / 2);
  }
  commit();
  toast(tr('Réglages collés sur {0} clip(s)').replace('{0}', list.length), 'ok');
}
export function resetLook() {
  const list = editable().filter(visual);
  if (!need(list, 'Sélectionne d’abord un clip')) return;
  for (const c of list) {
    Object.assign(c, { transform: TRANSFORM(), adjust: ADJUST(), filter: { name: 'none', amount: 100 }, blend: 'source-over', crop: { l: 0, r: 0, t: 0, b: 0 }, animIn: { type: 'none', duration: 0.5 }, animOut: { type: 'none', duration: 0.5 } });
    c.chroma.enabled = c.motion.enabled = false;
    for (const k of ['grade', 'overlay', 'mask', 'style', 'animLoop', 'keys']) delete c[k];
  }
  commit();
  toast('Clip remis à zéro');
}

// ---------------------------------------------------------- découpe automatique
/** Morceau [a, b] (secondes depuis le début du clip), avec ses images clés, ses fondus et son mouvement */
export function pieceOf(c, a, b) {
  const p = structuredClone(c), dur = c.duration;
  p.id = newId();
  p.duration = b - a;
  p.in = c.in + a * c.speed;
  p.start = c.start + a;
  if (a > EPS) { p.fadeIn = 0; p.animIn = { ...p.animIn, type: 'none' }; p.transition = { ...p.transition, type: 'none' }; }
  if (b < dur - EPS) { p.fadeOut = 0; p.animOut = { ...p.animOut, type: 'none' }; }
  if (c.motion?.enabled) {
    const at = (q) => Object.fromEntries(['x', 'y', 'scale', 'rotation', 'opacity'].map((k) => [k, c.transform[k] + (c.motion.to[k] - c.transform[k]) * q]));
    Object.assign(p.transform, at(a / dur));
    p.motion.to = { ...p.motion.to, ...at(b / dur) };
  }
  if (c.keys?.length) {
    const inside = c.keys.filter((k) => k.t > a + EPS && k.t < b - EPS).map((k) => ({ ...k, t: +(k.t - a).toFixed(3) }));
    p.keys = [{ ...keyAt(c, a), t: 0 }, ...inside, { ...keyAt(c, b), t: +(b - a).toFixed(3) }];
  }
  return p;
}
/** Remplace un clip par ses morceaux ; tight : bout à bout, et la suite de la ligne se resserre */
function replaceBy(c, spans, tight) {
  const pieces = spans.map(([a, b]) => pieceOf(c, a, b));
  const end = clipEnd(c);
  if (tight) {
    let t = c.start;
    for (const p of pieces) { p.start = t; t += p.duration; }
    const gain = end - t;
    for (const x of M.project.clips) if (x.id !== c.id && x.track === c.track && x.start >= end - EPS) x.start -= gain;
  }
  M.project.clips = M.project.clips.filter((x) => x.id !== c.id).concat(pieces);
  return pieces;
}
const hasSound = (c) => sound(c) && !!M.media.get(c.media)?.peaks;
/** Niveau du son du média à l'instant mt (0 à 1) */
function levelAt(c, local) {
  const { rate, data } = M.media.get(c.media).peaks;
  return data[Math.floor((c.in + local * c.speed) * rate)] || 0;
}
/** Passages où l'on entend quelque chose : [[début, fin]…] en secondes du clip */
export function loudSpans(c, { level = 0.05, minGap = 0.5, margin = 0.12 } = {}) {
  const step = 1 / 50, spans = [];
  let cur = null;
  for (let t = 0; t < c.duration; t += step) {
    if (levelAt(c, t) < level) continue;
    if (cur && t - cur[1] < minGap) cur[1] = t + step;
    else spans.push((cur = [t, t + step]));
  }
  // un peu d'air autour des mots, sans jamais se chevaucher
  const out = [];
  for (const [a, b] of spans) {
    const s = [Math.max(0, a - margin), Math.min(c.duration, b + margin)], last = out[out.length - 1];
    if (last && s[0] <= last[1] + 0.05) last[1] = s[1];
    else if (s[1] - s[0] > 0.08) out.push(s);
  }
  return out;
}
const loudest = (c) => { let m = 0; for (let t = 0; t < c.duration; t += 0.02) m = Math.max(m, levelAt(c, t)); return m; };
export function cutSilences(c, opts) {
  const spans = loudSpans(c, opts);
  if (!spans.length) return null;
  const kept = spans.reduce((s, [a, b]) => s + b - a, 0), removed = c.duration - kept;
  if (removed < 0.1) return { pieces: [c], removed: 0 };
  const pieces = replaceBy(c, spans, true);
  M.sel = new Set(pieces.map((p) => p.id));
  commit();
  return { pieces, removed };
}
export async function cutSilencesDialog() {
  const c = under(sound)[0];
  if (!c) return toast('Sélectionne une vidéo ou un son où quelqu’un parle');
  if (!hasSound(c)) return toast('Le son de ce clip n’est pas encore prêt (ou il n’en a pas)');
  const v = await form('Couper les silences', [
    { name: 'gap', label: 'Silence à partir de (secondes)', type: 'number', value: 0.5, min: 0.1, max: 5, step: 0.1 },
    { name: 'sens', label: 'Ce qui compte comme un silence', type: 'select', value: '0.08', options: [['0.04', 'Seulement le vrai silence'], ['0.08', 'Normal'], ['0.16', 'Même les bruits de fond'], ['0.28', 'Tout ce qui n’est pas fort']] },
    { name: 'margin', label: 'Garder autour des mots (secondes)', type: 'number', value: 0.12, min: 0, max: 1, step: 0.02 },
  ], 'Couper');
  if (!v) return;
  const r = cutSilences(c, { level: Math.max(0.004, loudest(c) * +v.sens), minGap: Math.max(0.1, +v.gap || 0.5), margin: Math.max(0, +v.margin || 0) });
  if (!r) return toast('Ce clip est entièrement silencieux');
  if (!r.removed) return toast('Aucun silence à couper');
  toast(tr('{0} s de silence en moins, {1} morceaux · Ctrl+Z pour annuler').replace('{0}', r.removed.toFixed(1)).replace('{1}', r.pieces.length), 'ok', 5000);
}

async function videoSink(c, opts) {
  const B = await lib(), rt = M.media.get(c.media);
  if (!hasData(rt)) throw new Error('média introuvable');
  const input = new B.Input({ source: mediaSource(B, rt), formats: B.ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt || !(await vt.canDecode())) { input.dispose?.(); throw new Error('cette vidéo ne peut pas être décodée ici'); }
  return { B, input, vt, sink: new B.CanvasSink(vt, typeof opts === 'function' ? opts(vt) : opts) };
}
/** Change de plan : instants (secondes du clip) où l'image change d'un coup */
export async function findScenes(c, { threshold = 0.16, onProgress, isCancelled } = {}) {
  const { input, sink } = await videoSink(c, { width: 32, height: 18, fit: 'fill', poolSize: 2 });
  const cv = makeCanvas(32, 18), x = cv.getContext('2d', { willReadFrequently: true });
  const grab = (src) => { x.drawImage(src, 0, 0, 32, 18); const d = x.getImageData(0, 0, 32, 18).data, o = new Float32Array(32 * 18 * 3); for (let i = 0, j = 0; i < d.length; i += 4) { o[j++] = d[i]; o[j++] = d[i + 1]; o[j++] = d[i + 2]; } return o; };
  const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length / 255; };
  // une image sur 5 par seconde d'abord, puis on cherche l'image exacte autour de chaque changement
  const scan = async (from, to, step, cb) => {
    const times = [];
    for (let t = from; t < to - EPS; t += step) times.push(t);
    let prev = null, i = 0;
    for await (const f of sink.canvasesAtTimestamps(times.map((t) => c.in + t * c.speed))) {
      if (isCancelled?.()) return;
      const g = f ? grab(f.canvas) : prev;
      if (g && prev) cb(diff(prev, g), times[i], times[i - 1]);
      if (g) prev = g;
      i++;
      if (i % 25 === 0) { onProgress?.(i / times.length); await new Promise((r) => setTimeout(r, 0)); }
    }
  };
  const rough = [], cuts = [];
  try {
    await scan(0, c.duration, 0.2, (d, t, before) => d > threshold && rough.push([before, t]));
    const f = 1 / 30;
    for (const [a, b] of rough) {
      let best = 0, at = b;
      await scan(a, b + f, f, (d, t) => { if (d > best) { best = d; at = t; } });
      // un fondu change petit à petit : pas une coupe
      if (best > threshold * 0.6 && at > 0.15 && at < c.duration - 0.15 && (!cuts.length || at - cuts[cuts.length - 1] > 0.25)) cuts.push(+at.toFixed(3));
    }
  } finally { input.dispose?.(); }
  return cuts;
}
export async function splitScenes() {
  const c = under((x) => x.type === 'video')[0];
  if (!c) return toast('Sélectionne une vidéo');
  if (!fastAvailable()) return toast('Le décodage vidéo n’est pas disponible sur ce PC');
  let cancelled = false;
  const pr = progress('Détection des plans', { onCancel: () => (cancelled = true) });
  try {
    const cuts = await findScenes(c, { isCancelled: () => cancelled, onProgress: (q) => pr.set(q, 'Analyse des images…') });
    pr.close();
    if (cancelled) return;
    if (!cuts.length) return toast('Un seul plan trouvé : rien à couper');
    const at = [0, ...cuts, c.duration];
    const pieces = replaceBy(c, cuts.concat(c.duration).map((b, i) => [at[i], b]), false);
    M.sel = new Set(pieces.map((p) => p.id));
    commit();
    toast(tr('{0} plans trouvés et séparés').replace('{0}', pieces.length), 'ok', 4000);
  } catch (e) { pr.close(); toast('Impossible : ' + (e.message || e), 'error'); }
}

// ---------------------------------------------------------- rythme, zooms, musique
/** Cale les clips d'une ligne sur les marqueurs : chaque coupe tombe sur un temps fort */
export function fitToMarkers() {
  let list = editable().filter((c) => visual(c)).sort((a, b) => a.start - b.start);
  if (list.length < 2 && M.project.tracks[0]) list = clipsOn(list[0]?.track || M.project.tracks[0].id).filter((c) => visual(c) && !locked(c));
  if (list.length < 2) return toast('Il faut au moins 2 clips visuels sur la même ligne');
  if (list.some((c) => c.track !== list[0].track)) return toast('Choisis des clips d’une seule ligne');
  let t = list[0].start;
  const marks = M.project.markers.filter((m) => m > t + 0.2);
  if (!marks.length) return toast('Pose d’abord des marqueurs (M), ou utilise « Détecter le rythme » sur la musique');
  const first = t, oldEnd = clipEnd(list[list.length - 1]);
  let n = 0;
  for (const c of list) {
    const target = marks.find((m) => m > t + 0.2);
    c.start = t;
    if (target !== undefined) {
      const len = target - t, avail = mediaLength(c) - c.in;
      if (len * c.speed > avail && Number.isFinite(avail)) c.speed = Math.max(0.1, avail / len); // vidéo trop courte : on la ralentit juste ce qu'il faut
      c.duration = len;
      if (c.keys) c.keys = c.keys.filter((k) => k.t <= len);
      if (!c.keys?.length) delete c.keys;
      n++;
    }
    c.fadeIn = Math.min(c.fadeIn, c.duration / 2);
    c.fadeOut = Math.min(c.fadeOut, c.duration / 2);
    t = clipEnd(c);
  }
  // le reste de la ligne suit
  const ids = new Set(list.map((c) => c.id)), shift = t - oldEnd;
  const rest = clipsOn(list[0].track).filter((c) => !ids.has(c.id) && c.start >= first);
  for (const c of rest) if (c.start >= oldEnd - EPS) c.start += shift;
  settleMoved(rest.filter((c) => c.start < t));
  commit();
  toast(tr('{0} clips calés sur le rythme').replace('{0}', n), 'ok');
}
/** Un clip sur deux un peu agrandi : les coupes d'une même prise se voient moins */
export function alternateZoom(k = 1.15) {
  const list = editable().filter((c) => ['video', 'image', 'gif', 'anim'].includes(c.type)).sort((a, b) => a.start - b.start);
  if (list.length < 2) return toast('Sélectionne plusieurs clips qui se suivent (par exemple après « Couper les silences »)');
  list.forEach((c, i) => { if (i % 2 === 0) return; c.transform.scale *= k; for (const q of c.keys || []) if (q.scale) q.scale *= k; });
  commit();
  toast('Zoom alterné appliqué : les coupes se voient moins', 'ok');
}
/** Coup de zoom à la tête de lecture : ça grossit vite, ça tient, ça revient */
export function punchZoom(k = 1.35, hold = 0.8) {
  const c = under(visual)[0];
  if (!c) return toast('Place la tête de lecture sur une vidéo ou une image');
  const l = M.time - c.start, room = c.duration - l;
  if (room < 0.4) return toast('Il faut un peu plus de place avant la fin du clip');
  const h = Math.min(hold, room - 0.36), base = keyAt(c, l)?.scale ?? c.transform.scale;
  const t = [0, 0.14, 0.14 + h, Math.min(room, 0.36 + h)];
  c.keys = (c.keys || []).filter((q) => q.t < l - EPS || q.t > l + t[3] + EPS);
  t.forEach((d, i) => { const q = addKey(c, c.start + l + d); q.scale = i === 1 || i === 2 ? base * k : base; q.ease = 'out'; });
  commit();
  toast('Coup de zoom ajouté', 'ok');
}
/** Baisse la musique quand un autre son (une voix…) se fait entendre */
export function duck(c, amount = 0.25) {
  const others = M.project.clips.filter((x) => x.id !== c.id && x.track !== c.track && hasSound(x) && !x.muted && !x.off && !trackById(x.track)?.muted && x.start < clipEnd(c) && clipEnd(x) > c.start);
  let spans = [];
  for (const x of others) for (const [a, b] of loudSpans(x, { level: Math.max(0.01, loudest(x) * 0.12), minGap: 0.8, margin: 0.15 })) spans.push([Math.max(0, x.start + a - c.start), Math.min(c.duration, x.start + b - c.start)]);
  spans = spans.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const joined = [];
  for (const s of spans) { const l = joined[joined.length - 1]; if (l && s[0] - l[1] < 0.9) l[1] = Math.max(l[1], s[1]); else joined.push([...s]); }
  if (!joined.length) return 0;
  const v = c.volume, low = +(v * amount).toFixed(3), keys = [];
  const add = (t, volume) => { t = Math.max(0, Math.min(c.duration, t)); if (!keys.length || t > keys[keys.length - 1].t + 0.005) keys.push({ t: +t.toFixed(3), volume, ease: 'linear' }); };
  for (const [a, b] of joined) { if (a > 0.02) add(a - 0.25, v); add(a, low); add(b, low); if (b < c.duration - 0.02) add(b + 0.4, v); }
  const rest = (c.keys || []).map(({ volume, ...q }) => q).filter((q) => ['x', 'y', 'scale', 'rotation', 'opacity'].some((p) => Number.isFinite(q[p])));
  c.keys = [...rest, ...keys].sort((a, b) => a.t - b.t);
  commit();
  return joined.length;
}
export function duckSelected() {
  const c = editable().find((x) => x.type === 'audio');
  if (!c) return toast('Sélectionne la musique (un clip audio) à baisser sous les voix');
  if (M.project.clips.some((x) => sound(x) && x.id !== c.id && !M.media.get(x.media)?.peaks && mediaById(x.media)?.hasAudio !== false)) toast('Certains sons sont encore en préparation : relance l’outil dans un instant s’il en manque');
  const n = duck(c);
  toast(n ? tr('Musique baissée sous {0} passage(s) parlé(s)').replace('{0}', n) : 'Aucun autre son au-dessus de cette musique', n ? 'ok' : 'info', 4000);
}

// ---------------------------------------------------------- à l'envers
const REV_MAX = 90; // secondes : au-delà, le calcul serait très long
export async function reverseSelected() {
  const c = under((x) => ['video', 'audio', 'gif', 'anim'].includes(x.type))[0];
  if (!c) return toast('Sélectionne une vidéo, un son, un GIF ou une animation');
  if (c.type === 'gif' || c.type === 'anim') {
    if (c.reverse) delete c.reverse; else c.reverse = true;
    commit();
    return toast(c.reverse ? 'Clip à l’envers' : 'Clip remis à l’endroit', 'ok');
  }
  // déjà retourné : on reprend l'original, sans rien recalculer
  if (c.revFrom && mediaById(c.revFrom.media)) {
    const len = c.duration * c.speed;
    const back = c.revFrom.from + c.revFrom.len - c.in - len;
    Object.assign(c, { media: c.revFrom.media, in: Math.max(0, back) });
    delete c.revFrom;
    commit();
    return toast('Clip remis à l’endroit', 'ok');
  }
  const len = c.duration * c.speed;
  if (c.type === 'video' && len > REV_MAX) return toast(tr('Maximum {0} s à la fois : coupe d’abord le passage à retourner').replace('{0}', REV_MAX), 'info', 5000);
  if (c.type === 'video' && !fastAvailable()) return toast('Le décodage vidéo n’est pas disponible sur ce PC');
  let cancelled = false;
  const pr = progress('Lecture à l’envers', { onCancel: () => (cancelled = true) });
  logActivity(`Montage : clip à l’envers (${Math.round(len)} s)`);
  try {
    const m = await makeReversed(c, len, (q, s) => pr.set(q, s), () => cancelled);
    pr.close();
    if (!m || cancelled) return toast('Annulé');
    if (!clipById(c.id)) return; // supprimé pendant le calcul
    c.revFrom = { media: c.media, from: c.in, len };
    c.media = m.id;
    c.in = 0;
    if (m.duration) c.duration = Math.min(c.duration, m.duration / c.speed);
    commit();
    toast('Clip à l’envers (relance l’outil pour le remettre à l’endroit)', 'ok', 4000);
  } catch (e) { pr.close(); toast('Impossible : ' + (e.message || e), 'error', 5000); }
}
async function reversedSound(c, len) {
  const pcm = await streamPCM(M.media.get(c.media), SR).catch(() => null);
  if (!pcm) return null;
  const s = Math.min(pcm.length - 1, Math.round(c.in * SR)), n = Math.max(1, Math.min(pcm.length - s, Math.round(len * SR)));
  const buf = new AudioBuffer({ numberOfChannels: Math.min(2, pcm.numberOfChannels), length: n, sampleRate: SR });
  for (let i = 0; i < buf.numberOfChannels; i++) buf.copyToChannel(pcm.getChannelData(i).slice(s, s + n).reverse(), i);
  return buf;
}
async function makeReversed(c, len, onProgress, isCancelled) {
  const name = `${tr('Lu à l’envers')} – ${(c.name || 'clip').replace(/\.[a-z0-9]{2,4}$/i, '')}`;
  onProgress(0.02, 'Son…');
  const buf = mediaById(c.media)?.hasAudio === false ? null : await reversedSound(c, len);
  if (c.type === 'audio') {
    if (!buf) throw new Error('ce clip n’a pas de son');
    const { encodeWav } = await import('./audiotools.js');
    return addMedia({ name: name + '.wav', bytes: encodeWav(Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i))) });
  }
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  let W = 0, H = 0;
  const { B, input, vt, sink } = await videoSink(c, (v) => {
    const k = Math.min(1, 1920 / Math.max(v.displayWidth, v.displayHeight));
    W = even(v.displayWidth * k);
    H = even(v.displayHeight * k);
    return { width: W, height: H, fit: 'fill' };
  });
  let output = null;
  try {
    const stats = await vt.computePacketStats(120).catch(() => null);
    const fps = Math.max(10, Math.min(60, Math.round(stats?.averagePacketRate || 30)));
    const bitrate = Math.max(4e6, Math.min(24e6, W * H * fps * 0.15));
    const pick = async (kind, list) => { const codec = await B.getFirstEncodableVideoCodec(list, { width: W, height: H, bitrate, frameRate: fps }); return codec && { kind, codec }; };
    const fmt = (await pick('mp4', ['avc'])) || (await pick('webm', ['vp9', 'vp8']));
    if (!fmt) throw new Error('aucun encodeur vidéo disponible');
    output = new B.Output({ format: fmt.kind === 'mp4' ? new B.Mp4OutputFormat({ fastStart: 'in-memory' }) : new B.WebMOutputFormat(), target: new B.BufferTarget() });
    const cv = makeCanvas(W, H), x = cv.getContext('2d'), video = new B.CanvasSource(cv, { codec: fmt.codec, bitrate, keyFrameInterval: 1 });
    output.addVideoTrack(video, { frameRate: fps });
    let sound = null;
    if (buf && typeof AudioEncoder === 'function') {
      const ac = await B.getFirstEncodableAudioCodec(fmt.kind === 'mp4' ? ['aac', 'opus'] : ['opus'], { numberOfChannels: buf.numberOfChannels, sampleRate: SR, bitrate: 192e3 });
      if (ac) { sound = new B.AudioBufferSource({ codec: ac, bitrate: 192e3 }); output.addAudioTrack(sound); }
    }
    await output.start();
    if (sound) { await sound.add(buf); sound.close(); }
    // on lit la vidéo par petits paquets, du dernier au premier ; dans chaque paquet, les images sont réécrites à l'envers.
    // Le paquet tient dans ~150 Mo d'images, quelle que soit la taille de la vidéo.
    const total = Math.max(1, Math.round(len * fps)), size = Math.max(4, Math.min(30, Math.floor(150e6 / (W * H * 4))));
    let k = 0;
    for (let hi = total; hi > 0; hi -= size) {
      const lo = Math.max(0, hi - size), times = [], got = [];
      for (let i = lo; i < hi; i++) times.push(c.in + (i + 0.5) / fps);
      for await (const f of sink.canvasesAtTimestamps(times)) got.push(f?.canvas || got[got.length - 1] || null);
      for (const f of got.reverse()) {
        if (isCancelled()) { await output.cancel(); return null; }
        if (f) x.drawImage(f, 0, 0, W, H);
        await video.add(k / fps, 1 / fps);
        k++;
      }
      onProgress(0.05 + 0.9 * (k / total), `${tr('Image')} ${k} / ${total}`);
      await new Promise((r) => setTimeout(r, 0));
    }
    video.close();
    await output.finalize();
    return await addMedia({ name: `${name}.${fmt.kind}`, bytes: new Uint8Array(output.target.buffer) });
  } catch (e) {
    if (output) await output.cancel?.().catch(() => {});
    throw e;
  } finally { input.dispose?.(); }
}

// ---------------------------------------------------------- éléments prêts à l'emploi
function put(c, start = M.time) {
  c.track = trackFor(c.type, null, start, c.duration).id;
  c.start = freeStart(c.track, start, c.duration);
  M.project.clips.push(c);
  M.sel = new Set([c.id]);
  commit();
  return c;
}
export function addCounter(mode) {
  const o = { up: ['Chrono', 10, {}], down: ['Compte à rebours', 5, {}], number: ['Nombre qui monte', 3, { from: 0, to: 1000 }] }[mode];
  return put(makeClip('text', null, { name: tr(o[0]), duration: o[1], text: { ...TEXT_DEFAULT(), content: '#', size: 160, counter: { mode, ...o[2] } } }));
}
export function addProgressBar(color = '#ff004d') {
  const p = M.project, d = projectDuration();
  if (d <= 0) return toast('Le montage est vide : ajoute d’abord des médias');
  const h = Math.max(6, Math.round(p.height * 0.012));
  const c = makeClip('shape', null, { name: tr('Barre de progression'), duration: d, color, shape: { kind: 'rect', w: p.width, h, progress: true } });
  c.transform.y = 1 - h / 2 / p.height;
  return put(c, 0);
}
export function insertTrack(id) {
  const list = M.project.tracks, i = list.findIndex((t) => t.id === id);
  list.splice(i + 1, 0, makeTrack('line', `${tr('Ligne')} ${list.length + 1}`));
  ensureLines();
  commit();
}
