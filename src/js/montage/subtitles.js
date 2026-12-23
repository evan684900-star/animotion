// Mode Montage : sous-titres .srt / .vtt (importer en clips texte, exporter les textes en .srt)
import { tr } from '../i18n.js';
import { M, makeClip, makeTrack, TEXT_DEFAULT, clipById, trackById, commit, clipEnd } from './model.js';
import { TEXT_PRESETS } from './edit.js';
import { toast } from '../dialogs.js';
import { saveFile } from '../platform.js';

/** « 00:01:02,500 », « 01:02.5 », « 62.5 » → secondes */
function toSeconds(s) {
  const m = String(s).trim().replace(',', '.').match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$|^(\d+(?:\.\d+)?)$/);
  if (!m) return NaN;
  if (m[4] !== undefined) return +m[4];
  return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3];
}
/** Nettoie le texte d'un sous-titre : balises <i>, <b>, <font…>, {\an8}, voix <v Nom>… */
const clean = (t) => t.replace(/<v\s+[^>]*>/gi, '').replace(/<\/?[a-z][^>]*>/gi, '').replace(/\{\\[^}]*\}/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** Lit un fichier .srt ou .vtt → [{ start, end, text }] (secondes, texte sur une ou plusieurs lignes) */
export function parseSubtitles(src) {
  const text = String(src).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const out = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue; // en-tête WEBVTT, NOTE, STYLE…
    const [a, b] = lines[ti].split('-->');
    const start = toSeconds(a), end = toSeconds(String(b).trim().split(/\s+/)[0]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = clean(lines.slice(ti + 1).join('\n'));
    if (body) out.push({ start, end, text: body });
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Coupe une ligne trop longue (environ 42 caractères, comme les sous-titres de télé) */
function wrap(t, max = 42) {
  return t.split('\n').map((line) => {
    if (line.length <= max) return line;
    const words = line.split(/\s+/), rows = [];
    let cur = '';
    for (const w of words) {
      if (cur && (cur + ' ' + w).length > max) { rows.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
    }
    if (cur) rows.push(cur);
    return rows.join('\n');
  }).join('\n');
}

/** Style de base des sous-titres, à la taille du projet */
function subtitleStyle() {
  const p = M.project, base = TEXT_PRESETS.soustitre.text;
  return { ...TEXT_DEFAULT(), ...base, size: Math.round(Math.min(p.width, p.height) * 0.06) };
}

/** Ajoute les sous-titres sur une nouvelle ligne « Sous-titres », tout en haut. Renvoie le nombre ajouté */
export function addSubtitles(cues, name = 'Sous-titres', offset = 0) {
  if (!M.project || !cues.length) return 0;
  const track = makeTrack('line', tr(name));
  M.project.tracks.push(track);
  const style = subtitleStyle();
  const ids = [];
  for (const q of cues) {
    const c = makeClip('text', track.id, {
      name: q.text.split('\n')[0].slice(0, 40),
      start: +(q.start + offset).toFixed(3),
      duration: Math.max(0.2, +(q.end - q.start).toFixed(3)),
      text: { ...style, content: wrap(q.text) },
      subtitle: true,
    });
    c.transform.y = 0.86;
    M.project.clips.push(c);
    ids.push(c.id);
  }
  M.sel = new Set(ids.slice(0, 1));
  commit();
  return ids.length;
}

export function importSubtitlesText(text, fileName = 'Sous-titres') {
  const cues = parseSubtitles(text);
  if (!cues.length) {
    toast('Aucun sous-titre trouvé dans ce fichier (formats .srt et .vtt)', 'warn', 5000);
    return 0;
  }
  const n = addSubtitles(cues, 'Sous-titres');
  toast(`${n} sous-titres importés de « ${fileName} » sur une nouvelle ligne`, 'ok', 4500);
  return n;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');
function srtTime(s) {
  const ms = Math.max(0, Math.round(s * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}
/** Les textes à exporter : ceux de la ligne du texte sélectionné, sinon tous les sous-titres, sinon tous les textes */
export function subtitleClips() {
  const p = M.project, texts = p.clips.filter((c) => c.type === 'text' && String(c.text?.content || '').trim());
  const sel = [...M.sel].map(clipById).find((c) => c?.type === 'text');
  let list = sel ? texts.filter((c) => c.track === sel.track) : texts.filter((c) => c.subtitle);
  if (!list.length) list = texts;
  return list.sort((a, b) => a.start - b.start);
}
export function toSRT(clips = subtitleClips()) {
  return clips.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(clipEnd(c))}\n${String(c.text.content).trim()}\n`).join('\n');
}
export async function exportSubtitles() {
  const list = subtitleClips();
  if (!list.length) return toast('Aucun texte à exporter : ajoute des textes ou importe des sous-titres', 'warn');
  const ok = await saveFile(new TextEncoder().encode('\uFEFF' + toSRT(list)), `${(M.name || 'sous-titres').replace(/[\\/:*?"<>|]/g, '')}.srt`, [{ name: 'Sous-titres SRT', extensions: ['srt'] }]);
  if (ok) toast(`${list.length} sous-titres exportés en .srt (YouTube, VLC, lecteurs vidéo…)`, 'ok', 4000);
}

/** Donne à tous les textes de la même ligne le style (police, taille, couleurs, fond, position, animations) de ce texte */
export function applyStyleToLine(c) {
  if (!c || c.type !== 'text') return 0;
  let n = 0;
  for (const o of M.project.clips) {
    if (o === c || o.type !== 'text' || o.track !== c.track) continue;
    o.text = { ...structuredClone(c.text), content: o.text.content };
    o.transform = { ...structuredClone(c.transform) };
    o.animIn = structuredClone(c.animIn);
    o.animOut = structuredClone(c.animOut);
    n++;
  }
  if (n) commit();
  toast(n ? `Style appliqué aux ${n} autres textes de la ligne « ${trackById(c.track)?.name || ''} »` : 'Aucun autre texte sur cette ligne', n ? 'ok' : 'warn');
  return n;
}
