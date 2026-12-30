// Mode Montage : timeline multipiste (DOM)
import { M, displayTracks, clipsOn, clipEnd, clipById, trackById, mediaById, projectDuration, commit, emitChange, freeStart, kindFor, mediaLength, fmtTime } from './model.js';
import { seek, range } from './player.js';
import { withGroups, settleMoved, markerName, renameMarker } from './pro.js';
import { clipMenu, headMenu, markerMenu, emptyMenu } from './menus.js';
import { store } from '../state.js';
import { el, escapeHtml } from '../util.js';
import { icon } from '../icons.js';
import { EFFECTS } from './engine.js';

// hauteur des lignes, au choix : petites, normales, grandes
export const ROW_SIZES = [36, 56, 88];
let rowSize = ROW_SIZES.includes(store('montageRow')) ? store('montageRow') : 56;
const rowH = () => rowSize;
export function cycleRowSize() {
  rowSize = ROW_SIZES[(ROW_SIZES.indexOf(rowSize) + 1) % ROW_SIZES.length];
  store('montageRow', rowSize);
  renderTimeline();
}
const TYPE_ICON = { video: 'film', image: 'image', gif: 'gif', anim: 'brush', color: 'palette', shape: 'shapes', text: 'text', effect: 'sparkle', audio: 'music' };
const ic = (n) => icon(n, 12, 2);
let root, heads, scroll, content, ruler, playhead, marquee, drag = null;

export function initTimeline(container, toolbar) {
  root = container;
  root.innerHTML = '';
  root.append(toolbar);
  const body = el('div', 'mt-tl-body');
  heads = el('div', 'mt-tl-heads');
  scroll = el('div', 'mt-tl-scroll');
  content = el('div', 'mt-tl-content');
  ruler = el('canvas', 'mt-ruler');
  playhead = el('div', 'mt-playhead', '<span></span>');
  marquee = el('div', 'mt-marquee hidden');
  scroll.appendChild(content);
  body.append(heads, scroll);
  root.appendChild(body);
  scroll.addEventListener('scroll', () => {
    heads.scrollTop = scroll.scrollTop;
    drawRuler();
  });
  scroll.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const rect = scroll.getBoundingClientRect();
    const t = (e.clientX - rect.left + scroll.scrollLeft) / M.zoom;
    setZoom(M.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), t, e.clientX - rect.left);
  }, { passive: false });
  content.addEventListener('pointerdown', onDown);
  content.addEventListener('dblclick', onDbl);
  content.addEventListener('contextmenu', onMenu);
  // déposer un média de la bibliothèque sur une piste
  content.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/animotion-media')) e.preventDefault(); });
  content.addEventListener('drop', (e) => {
    const id = e.dataTransfer.getData('text/animotion-media');
    if (!id) return;
    e.preventDefault();
    const { t, track } = posAt(e);
    import('./edit.js').then(({ addMediaClip }) => {
      const m = mediaById(id);
      if (m) addMediaClip(m, { track: track?.id, start: t });
    });
  });
  renderTimeline();
}

export function setZoom(z, anchorT = M.time, anchorPx = null) {
  M.zoom = Math.max(8, Math.min(600, z));
  renderTimeline();
  if (anchorPx !== null) scroll.scrollLeft = anchorT * M.zoom - anchorPx;
  emitChange('zoom');
}

function posAt(e) {
  const r = content.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top - 26;
  let acc = 0, track = null;
  for (const tr of displayTracks()) {
    const h = rowH(tr);
    if (y >= acc && y < acc + h) { track = tr; break; }
    acc += h;
  }
  return { t: Math.max(0, x / M.zoom), track, x, y };
}

// ---------------------------------------------------------- rendu
export function renderTimeline() {
  if (!root || !M.project) return;
  const tracks = displayTracks();
  const total = Math.max(projectDuration() + 10, 30, (scroll.clientWidth || 800) / M.zoom + 5);
  const width = Math.ceil(total * M.zoom);
  content.style.width = width + 'px';
  heads.innerHTML = '<div class="mt-head-ruler"></div>';
  content.innerHTML = '';
  ruler.width = Math.min(width, 32000);
  content.append(ruler, playhead, marquee);
  let y = 26;
  for (const tr of tracks) {
    const h = rowH(tr);
    // en-tête de piste
    const head = el('div', `mt-head k-${tr.kind}${tr.locked ? ' locked' : ''}`);
    head.style.height = h + 'px';
    const name = el('span', 'mt-head-name', escapeHtml(tr.name));
    name.title = 'Double-clic pour renommer';
    name.ondblclick = () => {
      const input = el('input', 'mt-head-input');
      input.value = tr.name;
      name.replaceWith(input);
      input.focus();
      input.select();
      const done = () => { tr.name = input.value.trim() || tr.name; commit(); };
      input.onblur = done;
      input.onkeydown = (ev) => { if (ev.key === 'Enter') input.blur(); ev.stopPropagation(); };
    };
    head.oncontextmenu = (ev) => { ev.preventDefault(); headMenu(ev.clientX, ev.clientY, tr); };
    const btns = el('div', 'mt-head-btns');
    const b = (ic, title, on, fn) => {
      const x = el('button', 'mt-hbtn' + (on ? ' on' : ''), icon(ic, 14));
      x.title = title;
      x.onclick = (ev) => { ev.stopPropagation(); fn(); commit(); };
      btns.appendChild(x);
    };
    b(tr.muted ? 'speakerOff' : 'speaker', 'Couper le son de la ligne', tr.muted, () => (tr.muted = !tr.muted));
    b(tr.hidden ? 'eyeOff' : 'eye', 'Masquer la ligne', tr.hidden, () => (tr.hidden = !tr.hidden));
    b(tr.locked ? 'lock' : 'unlock', 'Verrouiller la ligne', tr.locked, () => (tr.locked = !tr.locked));
    b('trash', 'Supprimer la ligne', false, () => import('./edit.js').then(({ removeTrack }) => removeTrack(tr.id)));
    const used = M.project.clips.some((c) => c.track === tr.id);
    head.append(el('span', 'mt-head-ic' + (used ? '' : ' free'), String(M.project.tracks.indexOf(tr) + 1)), name, btns);
    heads.appendChild(head);
    // ligne de la piste et ses clips
    const row = el('div', `mt-row k-${tr.kind}${tr.locked ? ' locked' : ''}${tr.hidden ? ' hidden-track' : ''}`);
    row.style.top = y + 'px';
    row.style.height = h + 'px';
    row.style.width = width + 'px';
    row.dataset.track = tr.id;
    content.appendChild(row);
    for (const c of clipsOn(tr.id)) row.appendChild(clipEl(c, h));
    y += h;
  }
  content.style.height = y + 'px';
  for (const m of M.project.markers) {
    const mk = el('div', 'mt-marker');
    mk.style.left = m * M.zoom + 'px';
    const name = markerName(m);
    if (name) mk.appendChild(el('span', 'mt-mk-name no-i18n', escapeHtml(name)));
    mk.title = `Marqueur ${fmtTime(m)} (double-clic pour le nommer, clic droit pour le retirer)`;
    mk.dataset.marker = m;
    content.appendChild(mk);
  }
  drawRuler();
  updatePlayhead();
}

function clipEl(c, h) {
  const m = c.media && mediaById(c.media);
  const missing = c.media && M.media.get(c.media)?.missing;
  const d = el('div', `mt-clip t-${c.type}${M.sel.has(c.id) ? ' sel' : ''}${missing ? ' missing' : ''}${c.off ? ' off' : ''}`);
  if (c.tag) { d.classList.add('tagged'); d.style.setProperty('--tag', c.tag); }
  d.dataset.id = c.id;
  d.style.left = c.start * M.zoom + 'px';
  const w = Math.max(4, c.duration * M.zoom);
  d.style.width = w + 'px';
  const label = c.type === 'text' && !c.text?.counter ? (c.text?.content || '').split('\n')[0] : c.type === 'effect' ? EFFECTS[c.effect?.type]?.[0] || 'Effet' : c.name || m?.name || c.type;
  const badges = [c.off ? ic('eyeOff') : '', c.group ? ic('merge') : '', c.reverse || c.revFrom ? '◀' : '', c.speed !== 1 ? `×${+c.speed.toFixed(2)}` : '', c.muted ? ic('speakerOff') : '', c.filter?.name !== 'none' || c.overlay || c.grade ? ic('palette') : '', c.chroma?.enabled ? ic('chroma') : '', c.motion?.enabled || (c.animLoop?.type && c.animLoop.type !== 'none') ? ic('motion') : ''].filter(Boolean).join(' ');
  if (['video', 'image', 'gif', 'anim'].includes(c.type) && w > 6) d.appendChild(thumbStrip(c, w, h - 6));
  if ((c.type === 'audio' || (c.type === 'video' && m?.hasAudio)) && w > 6) d.appendChild(waveStrip(c, w, c.type === 'audio' ? h - 22 : 14));
  if (c.type === 'color' || c.type === 'shape') d.style.setProperty('--clip-color', c.color);
  d.appendChild(el('div', 'mt-clip-label', `${missing || m?.noPicture ? ic('warning') : ic(TYPE_ICON[c.type] || 'film')} ${escapeHtml(missing ? 'Média introuvable' : m?.noPicture ? 'Image illisible (format HEVC ?) · ' + label : label)}${badges ? ` <b>${badges}</b>` : ''}`));
  if (m?.noPicture) d.title = 'Le son de cette vidéo se lit, mais pas son image : souvent le format HEVC / H.265 des téléphones. Convertis-la en MP4 H.264, ou installe l’extension « Vidéo HEVC » de Microsoft.';
  if (c.transition?.type && c.transition.type !== 'none') {
    const tr = el('div', 'mt-tr', ic('transition'));
    tr.style.width = Math.max(10, c.transition.duration * M.zoom) + 'px';
    tr.title = 'Transition d’entrée';
    d.appendChild(tr);
  }
  // images clés : des losanges sur le clip
  for (const [i, k] of (c.keys || []).entries()) {
    if (k.t < 0 || k.t > c.duration) continue;
    const dm = el('div', 'mt-key');
    dm.style.left = k.t * M.zoom + 'px';
    dm.dataset.key = i;
    dm.title = `Image clé à ${fmtTime(c.start + k.t)} (glisser pour la décaler)`;
    d.appendChild(dm);
  }
  if (c.fadeIn > 0) { const f = el('div', 'mt-fade l'); f.style.width = c.fadeIn * M.zoom + 'px'; d.appendChild(f); }
  if (c.fadeOut > 0) { const f = el('div', 'mt-fade r'); f.style.width = c.fadeOut * M.zoom + 'px'; d.appendChild(f); }
  d.append(el('div', 'mt-h l'), el('div', 'mt-h r'));
  return d;
}

function thumbStrip(c, w, h) {
  const rt = M.media.get(c.media);
  const cv = el('canvas', 'mt-thumbs');
  cv.width = Math.min(Math.round(w), 6000);
  cv.height = h;
  const x = cv.getContext('2d');
  const thumbs = rt?.thumbs || [];
  if (!thumbs.length) return cv;
  const tw = Math.max(16, Math.round((thumbs[0].c.width / thumbs[0].c.height) * h));
  for (let px = 0; px < cv.width; px += tw) {
    const mt = c.in + (px / M.zoom) * c.speed;
    let best = thumbs[0];
    for (const th of thumbs) if (Math.abs(th.t - mt) < Math.abs(best.t - mt)) best = th;
    x.drawImage(best.c, px, 0, tw, h);
  }
  return cv;
}

function waveStrip(c, w, h) {
  const rt = M.media.get(c.media);
  const cv = el('canvas', 'mt-wave');
  cv.width = Math.min(Math.round(w), 6000);
  cv.height = Math.max(8, h);
  if (!rt?.peaks) return cv;
  const x = cv.getContext('2d');
  x.fillStyle = c.type === 'audio' ? 'rgba(120,220,170,.9)' : 'rgba(160,200,255,.75)';
  const { rate, data } = rt.peaks;
  const gain = c.muted ? 0.15 : Math.min(2, c.volume);
  for (let px = 0; px < cv.width; px += 2) {
    const mt = c.in + (px / M.zoom) * c.speed;
    const i = Math.floor(mt * rate);
    const v = data[i] || 0;
    const bh = Math.max(1, v * gain * cv.height);
    x.fillRect(px, (cv.height - bh) / 2, 1.5, bh);
  }
  return cv;
}

function drawRuler() {
  if (!ruler) return;
  const x = ruler.getContext('2d');
  ruler.height = 26;
  x.clearRect(0, 0, ruler.width, 26);
  x.fillStyle = '#0d1119';
  x.fillRect(0, 0, ruler.width, 26);
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = steps.find((s) => s * M.zoom >= 70) || 600;
  const sub = step / 5;
  x.strokeStyle = '#33405a';
  x.fillStyle = '#8b97b0';
  x.font = '10px Segoe UI, sans-serif';
  x.beginPath();
  for (let i = 0; i * sub * M.zoom < ruler.width; i++) {
    const t = Math.round(i * sub * 1000) / 1000;
    const px = Math.round(t * M.zoom) + 0.5;
    const major = i % 5 === 0;
    x.moveTo(px, 26);
    x.lineTo(px, major ? 12 : 20);
    if (major) x.fillText(fmtTime(t, step < 1), px + 3, 10);
  }
  x.stroke();
  const r = range();
  if (r) {
    // zone de travail (I / O)
    x.fillStyle = 'rgba(255,163,0,.28)';
    x.fillRect(r.a * M.zoom, 0, (r.b - r.a) * M.zoom, 26);
    x.fillStyle = '#ffa300';
    x.fillRect(r.a * M.zoom, 0, 2, 26);
    x.fillRect(r.b * M.zoom - 2, 0, 2, 26);
  }
  x.fillStyle = 'rgba(47,140,255,.18)';
  x.fillRect(0, 22, projectDuration() * M.zoom, 4);
}

export function updatePlayhead() {
  if (!playhead) return;
  playhead.style.left = M.time * M.zoom + 'px';
  playhead.querySelector('span').textContent = fmtTime(M.time);
  // la timeline suit la tête de lecture pendant la lecture
  if (M.playing && scroll) {
    const px = M.time * M.zoom;
    if (px > scroll.scrollLeft + scroll.clientWidth - 40) scroll.scrollLeft = px - 80;
    if (px < scroll.scrollLeft) scroll.scrollLeft = Math.max(0, px - 40);
  }
}

// ---------------------------------------------------------- interactions
function snapCandidates(ignore) {
  const out = [0, M.time, ...M.project.markers];
  for (const c of M.project.clips) if (!ignore.has(c.id)) out.push(c.start, clipEnd(c));
  return out;
}
function snap(v, cands) {
  if (!M.snap) return v;
  let best = v, bd = 9 / M.zoom;
  for (const c of cands) if (Math.abs(c - v) < bd) { bd = Math.abs(c - v); best = c; }
  return best;
}

function onDown(e) {
  if (e.button !== 0) return;
  const target = e.target;
  const { t, track, y } = posAt(e);
  // marqueur : un clic y va (sans redessin ni capture, sinon le double-clic perd son marqueur)
  const mark = target.closest('.mt-marker');
  if (mark) return seek(+mark.dataset.marker);
  // règle (en haut) : déplacer la tête de lecture
  if (y < 0 || target === ruler || target.closest('.mt-playhead')) {
    content.setPointerCapture(e.pointerId);
    seek(t);
    drag = { kind: 'seek' };
    content.onpointermove = (ev) => drag?.kind === 'seek' && seek(snap(posAt(ev).t, snapCandidates(new Set())));
    content.onpointerup = () => { drag = null; content.onpointermove = null; };
    return;
  }
  const clipNode = target.closest('.mt-clip');
  if (!clipNode) {
    if (!e.shiftKey) M.sel.clear();
    emitChange('selection');
    renderTimeline();
    // cadre de sélection
    const p = posAt(e);
    drag = { kind: 'marquee', x0: p.x, y0: p.y, base: new Set(M.sel) };
    content.setPointerCapture(e.pointerId);
    content.onpointermove = onMarquee;
    content.onpointerup = content.onpointercancel = () => {
      content.onpointermove = content.onpointerup = content.onpointercancel = null;
      const moved = drag?.moved;
      drag = null;
      marquee.classList.add('hidden');
      if (moved) emitChange('selection');
    };
    return;
  }
  const c = clipById(clipNode.dataset.id);
  if (!c) return;
  if (e.shiftKey || e.ctrlKey) {
    // un groupe entre et sort de la sélection en entier
    const g = withGroups(new Set([c.id])), out = M.sel.has(c.id);
    for (const id of g) out ? M.sel.delete(id) : M.sel.add(id);
  } else if (!M.sel.has(c.id)) M.sel = withGroups(new Set([c.id]));
  emitChange('selection');
  renderTimeline();
  if (trackById(c.track)?.locked) return;
  const keyIdx = target.closest('.mt-key')?.dataset.key;
  const slip = e.altKey && ['video', 'audio', 'gif', 'anim'].includes(c.type);
  const mode = keyIdx !== undefined ? 'key' : slip ? 'slip' : target.classList.contains('mt-h') ? (target.classList.contains('l') ? 'trim-l' : 'trim-r') : 'move';
  const moving = mode === 'move' ? M.project.clips.filter((x) => M.sel.has(x.id) && !trackById(x.track)?.locked) : [c];
  drag = {
    kind: mode, c, key: c.keys?.[keyIdx], x0: e.clientX, t0: t, moved: false,
    orig: moving.map((x) => ({ x, start: x.start, duration: x.duration, in: x.in, track: x.track })),
    cands: snapCandidates(new Set(moving.map((x) => x.id))),
  };
  content.setPointerCapture(e.pointerId);
  content.onpointermove = onMove;
  content.onpointerup = content.onpointercancel = onUp;
}

function onMove(e) {
  if (!drag) return;
  const dt = (e.clientX - drag.x0) / M.zoom;
  if (Math.abs(e.clientX - drag.x0) > 2) drag.moved = true;
  if (!drag.moved) return;
  const o = drag.orig[0];
  if (drag.kind === 'move') {
    // aimantation sur le début ou la fin du clip principal
    const main = drag.orig.find((r) => r.x === drag.c) || o;
    let ns = Math.max(0, main.start + dt);
    const s1 = snap(ns, drag.cands), s2 = snap(ns + main.duration, drag.cands) - main.duration;
    ns = Math.abs(s1 - ns) <= Math.abs(s2 - ns) ? s1 : s2;
    const delta = ns - main.start;
    const minStart = Math.min(...drag.orig.map((r) => r.start));
    const d = Math.max(-minStart, delta);
    for (const r of drag.orig) r.x.start = r.start + d;
    // changement de ligne : tous les clips pris montent ou descendent ensemble (si chacun a une ligne où aller)
    const to = posAt(e).track, list = M.project.tracks, idx = (id) => list.findIndex((x) => x.id === id);
    if (to) {
      const dl = idx(to.id) - idx(main.track);
      if (drag.orig.every((r) => { const x = list[idx(r.track) + dl]; return x && !x.locked; })) for (const r of drag.orig) r.x.track = list[idx(r.track) + dl].id;
    }
  } else if (drag.kind === 'slip') {
    // Alt + glisser : le clip reste en place, c'est la vidéo (ou le son) qui glisse dedans
    const c = drag.c, m = mediaById(c.media), len = m?.duration || Infinity;
    const max = Number.isFinite(len) && !(['gif', 'anim'].includes(c.type) && c.loop) ? Math.max(0, len - c.duration * c.speed) : Infinity;
    c.in = Math.max(0, Math.min(max, o.in - dt * c.speed));
  } else if (drag.kind === 'key') {
    const c = drag.c;
    drag.keyT ??= drag.key.t;
    drag.key.t = +Math.max(0, Math.min(c.duration, snap(c.start + drag.keyT + dt, drag.cands) - c.start)).toFixed(3);
    c.keys.sort((a, b) => a.t - b.t);
  } else if (drag.kind === 'trim-l') {
    const c = drag.c;
    let ns = snap(Math.max(0, o.start + dt), drag.cands);
    ns = Math.min(ns, o.start + o.duration - 0.05);
    const shift = ns - o.start;
    const limited = ['video', 'audio'].includes(c.type) || (['gif', 'anim'].includes(c.type) && !c.loop);
    if (limited && o.in + shift * c.speed < 0) ns = o.start - o.in / c.speed;
    c.start = ns;
    c.duration = o.duration - (ns - o.start);
    c.in = o.in + (ns - o.start) * c.speed;
    if (!c.camera) c.in = Math.max(0, c.in); // effet « Caméra » : les étapes restent calées, même si le clip commence plus tôt
    // les images clés restent au même moment de la vidéo
    if (c.keys?.length) {
      o.keyT ||= c.keys.map((k) => k.t);
      c.keys.forEach((k, i) => (k.t = +(o.keyT[i] - (ns - o.start)).toFixed(3)));
    }
  } else if (drag.kind === 'trim-r') {
    const c = drag.c;
    let ne = snap(o.start + o.duration + dt, drag.cands);
    const max = (mediaLength(c) - c.in) / c.speed;
    c.duration = Math.max(0.05, Math.min(ne - c.start, max));
  }
  emitChange('drag');
  renderTimeline();
}

function onMarquee(e) {
  if (drag?.kind !== 'marquee') return;
  const p = posAt(e), x0 = Math.min(p.x, drag.x0), x1 = Math.max(p.x, drag.x0), y0 = Math.min(p.y, drag.y0), y1 = Math.max(p.y, drag.y0);
  if (!drag.moved && x1 - x0 < 4 && y1 - y0 < 4) return;
  drag.moved = true;
  marquee.classList.remove('hidden');
  Object.assign(marquee.style, { left: x0 + 'px', top: y0 + 26 + 'px', width: x1 - x0 + 'px', height: y1 - y0 + 'px' });
  const hit = new Set(drag.base), rows = displayTracks();
  for (const c of M.project.clips) {
    const i = rows.findIndex((r) => r.id === c.track);
    if (rows[i]?.locked) continue;
    if (c.start * M.zoom < x1 && clipEnd(c) * M.zoom > x0 && i * rowH() < y1 && (i + 1) * rowH() > y0) hit.add(c.id);
  }
  M.sel = withGroups(hit);
  for (const n of content.querySelectorAll('.mt-clip')) n.classList.toggle('sel', M.sel.has(n.dataset.id));
}

function onMenu(e) {
  e.preventDefault();
  const mk = e.target.closest('.mt-marker'), node = e.target.closest('.mt-clip');
  if (mk) return markerMenu(e.clientX, e.clientY, mk.dataset.marker);
  const { t, track } = posAt(e);
  if (!node) return emptyMenu(e.clientX, e.clientY, t, track);
  const c = clipById(node.dataset.id);
  if (!c) return;
  if (!M.sel.has(c.id)) {
    M.sel = withGroups(new Set([c.id]));
    emitChange('selection');
    renderTimeline();
  }
  clipMenu(e.clientX, e.clientY, c);
}

function onUp() {
  content.onpointermove = null;
  content.onpointerup = content.onpointercancel = null;
  if (!drag) return;
  if (drag.moved) {
    if (drag.kind === 'move') {
      if (drag.orig.length === 1) drag.c.start = freeStart(drag.c.track, drag.c.start, drag.c.duration, drag.c.id);
      else settleMoved(drag.orig.map((r) => r.x));
    }
    commit();
  } else if (drag.kind === 'key' && drag.key) seek(drag.c.start + drag.key.t);
  drag = null;
  renderTimeline();
}

function onDbl(e) {
  const mk = e.target.closest('.mt-marker');
  if (mk) renameMarker(mk.dataset.marker);
}
