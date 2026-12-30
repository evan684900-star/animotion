// Mode Montage : export vidéo (avec le son), GIF et image
import { M, projectDuration, fmtTime } from './model.js';
import { renderFrame, hooks } from './engine.js';
import { range, audio, syncMedia, settle, pause } from './player.js';
import { encodeGIF } from '../gif.js';
import { saveFile, logActivity, isTauri, pickSavePath, writeAt } from '../platform.js';
import { backupNow } from '../recovery.js';
import { modal, toast, progress } from '../dialogs.js';
import { el, escapeHtml, makeCanvas, canvasToBytes, sleep } from '../util.js';
import { store } from '../state.js';
import { icon } from '../icons.js';
import { fixWebmDuration, recorderToDisk } from './webm.js';
import { encodeVideo, renderFrames, fastAvailable, Cancelled } from './fastexport.js';
import { creditsNeeded, showCredits } from './online.js';

const even = (v) => Math.max(2, Math.round(v / 2) * 2);
const safe = () => (M.name || 'montage').replace(/[\\/:*?"<>|]/g, '_');
export const videoMime = (kind) =>
  window.MediaRecorder
    ? (kind === 'mp4' ? ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'] : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']).find((t) => MediaRecorder.isTypeSupported(t))
    : null;

export async function showMontageExport() {
  pause();
  const dur = projectDuration();
  if (dur <= 0) return toast('Le montage est vide : ajoute d’abord des médias');
  const p = M.project;
  const saved = store('montageExport') || {};
  const fast = fastAvailable();
  const o = { tab: 'video', kind: fast || videoMime('mp4') ? 'mp4' : 'webm', scale: 1, fps: p.fps, quality: 'normale', sound: true, gifWidth: 480, gifFps: 15, loop: true, from: 0, to: dur, ...saved };
  // zone de travail posée avec I et O : c'est elle qu'on propose d'exporter
  const z = range();
  o.from = z ? Math.min(z.a, dur) : 0;
  o.to = z ? Math.min(z.b, dur) : dur;
  if (o.to - o.from < 0.05) { o.from = 0; o.to = dur; }
  const box = el('div', 'mx');
  const tabs = el('div', 'xp-tabs');
  const opts = el('div', 'mx-opts');
  const info = el('span', 'xp-info');
  box.append(tabs, opts);
  const nc = creditsNeeded();
  if (nc) {
    const warn = el('div', 'mx-credits', `${icon('info', 14)} ${nc} média${nc > 1 ? 's' : ''} trouvé${nc > 1 ? 's' : ''} en ligne demande${nc > 1 ? 'nt' : ''} de citer l’auteur. `);
    const b = el('button', 'link-btn', `${icon('list', 14)} Voir les crédits`);
    b.onclick = () => showCredits();
    warn.appendChild(b);
    box.appendChild(warn);
  }
  const row = (label, input, unit) => {
    const r = el('div', 'xp-row');
    r.append(el('label', null, escapeHtml(label)), input);
    if (unit) r.appendChild(el('span', 'muted', unit));
    opts.appendChild(r);
  };
  const sel = (options, val, on) => {
    const s = el('select');
    for (const [v, l, dis] of options) { const op = el('option', null, escapeHtml(l)); op.value = v; op.disabled = !!dis; op.selected = String(v) === String(val); s.appendChild(op); }
    s.onchange = () => { on(s.value); update(); };
    return s;
  };
  const num = (val, min, max, step, on) => {
    const i = el('input');
    Object.assign(i, { type: 'number', value: val, min, max, step });
    i.onchange = () => { on(Math.max(min, Math.min(max, +i.value))); update(); };
    return i;
  };
  const QUAL = { basse: 4e6, normale: 10e6, haute: 20e6, max: 40e6 };
  function build() {
    tabs.innerHTML = '';
    for (const [id, label, ic] of [['video', 'Vidéo', 'film'], ['gif', 'GIF', 'gif'], ['image', 'Image', 'image']]) {
      const b = el('button', 'xp-tab' + (o.tab === id ? ' active' : ''), `${icon(ic, 15)} ${label}`);
      b.onclick = () => { o.tab = id; build(); };
      tabs.appendChild(b);
    }
    opts.innerHTML = '';
    if (o.tab === 'video') {
      row('Format', sel([['mp4', 'MP4 (le plus compatible)', !fast && !videoMime('mp4')], ['webm', 'WebM', !fast && !videoMime('webm')]], o.kind, (v) => (o.kind = v)));
      row('Résolution', sel([1, 0.75, 0.5, 0.25].map((s) => [s, `${even(p.width * s)} × ${even(p.height * s)}${s === 1 ? ' (originale)' : ''}`]), o.scale, (v) => (o.scale = +v)));
      row('Images / s', sel([[24, '24'], [25, '25'], [30, '30'], [50, '50'], [60, '60']], o.fps, (v) => (o.fps = +v)));
      row('Qualité', sel([['basse', 'Basse (fichier léger)'], ['normale', 'Normale'], ['haute', 'Haute'], ['max', 'Maximale (fichier lourd)']], o.quality, (v) => (o.quality = v)));
      const c = el('label', 'rcheck');
      c.innerHTML = `<input type="checkbox" ${o.sound ? 'checked' : ''}><span>Inclure le son</span>`;
      c.querySelector('input').onchange = (e) => (o.sound = e.target.checked);
      row('Son', c);
    } else if (o.tab === 'gif') {
      row('Largeur', sel([240, 320, 480, 640, 800, 1080].map((w) => [w, `${w} px`]), o.gifWidth, (v) => (o.gifWidth = +v)));
      row('Images / s', sel([[8, '8'], [10, '10'], [12, '12'], [15, '15'], [20, '20'], [25, '25']], o.gifFps, (v) => (o.gifFps = +v)));
      const c = el('label', 'rcheck');
      c.innerHTML = `<input type="checkbox" ${o.loop ? 'checked' : ''}><span>Boucle infinie</span>`;
      c.querySelector('input').onchange = (e) => (o.loop = e.target.checked);
      row('Boucle', c);
    } else {
      row('Résolution', sel([1, 0.5, 2].map((s) => [s, `${even(p.width * s)} × ${even(p.height * s)}`]), o.scale, (v) => (o.scale = +v)));
      opts.appendChild(el('p', 'mt-tip', `Exporte l’image à la tête de lecture (${fmtTime(M.time)}).`));
    }
    if (o.tab !== 'image') {
      const r = el('div', 'mx-range');
      r.append(num(+o.from.toFixed(2), 0, dur, 0.1, (v) => (o.from = Math.min(v, o.to - 0.1))), el('span', 'muted', 'à'), num(+o.to.toFixed(2), 0.1, dur, 0.1, (v) => (o.to = Math.max(v, o.from + 0.1))), el('span', 'muted', 's'));
      row('Passage', r);
    }
    update();
  }
  function update() {
    const len = o.to - o.from;
    info.innerHTML = o.tab === 'video' ? `${fmtTime(len)} · ~${Math.max(1, Math.round((QUAL[o.quality] * len) / 8e6))} Mo · ${fast ? `${icon('bolt', 13)} export rapide (carte graphique)` : 'enregistré en temps réel'}`
      : o.tab === 'gif' ? `${Math.round(len * o.gifFps)} images · ${o.gifWidth} px de large` : 'Image PNG';
  }
  build();
  const go = await modal({
    title: 'Exporter le montage',
    content: box,
    wide: true,
    onOpen: (b) => b.querySelector('.modal-foot')?.prepend(info),
    buttons: [{ label: 'Annuler', value: false }, { label: 'Exporter', value: true, primary: true }],
  });
  store('montageExport', { tab: o.tab, kind: o.kind, scale: o.scale, fps: o.fps, quality: o.quality, sound: o.sound, gifWidth: o.gifWidth, gifFps: o.gifFps, loop: o.loop });
  if (!go) return;
  try {
    if (o.tab === 'video') await exportVideo({ ...o, bitrate: QUAL[o.quality] });
    else if (o.tab === 'gif') await exportGif(o);
    else await exportImage(o);
  } catch (e) {
    console.error(e);
    toast('Erreur pendant l’export : ' + (e.message || e), 'error', 7000);
  }
}

// chemin imposé (Claude) : pas de fenêtre « Enregistrer sous »
let forcedPath = null;
export async function exportToPath(path, fn) {
  forcedPath = path;
  try { return await fn(); } finally { forcedPath = null; }
}
// l'export image par image a échoué : on le dit clairement (journal + message), car le temps réel peut sauter des images
function realtimeFallback(path, o, why) {
  logActivity(`Montage : export image par image impossible (${why}), enregistrement en temps réel`);
  toast(`Export image par image impossible (${why}) : enregistrement en temps réel à la place. Des images peuvent sauter si le PC rame.`, 'error', 8000);
  return withPath(path, () => exportVideoRealtime(o));
}
// export en temps réel après l'export rapide : il réutilise le fichier déjà choisi (pas de deuxième fenêtre)
async function withPath(path, fn) {
  if (!path || forcedPath) return fn();
  return exportToPath(path, fn);
}
async function save(bytes, name, label, ext, extra = '') {
  const path = await saveFile(bytes, name, [{ name: label, extensions: [ext] }], forcedPath);
  if (path) toast(`Exporté : ${name}${extra}`, 'ok', extra ? 6000 : 2600);
  return path;
}

// textes de progression
const dureeTxt = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`);
const vitesseTxt = (v) => (v >= 1.05 ? `${v >= 10 ? Math.round(v) : v.toFixed(1).replace('.', ',')}× plus vite que la lecture` : 'à peu près en temps réel');
const etape = (s) => (typeof s === 'string' ? s : s ? `Image ${s.k} / ${s.n} · ${vitesseTxt(s.speed)} · reste ~${dureeTxt(s.left)}` : undefined);

/** Export vidéo : rapide (décodage + encodage par la carte graphique), sinon enregistrement en temps réel */
export async function exportVideo(o) {
  await backupNow(); // copie de secours à jour avant une opération lourde
  logActivity(`Montage : export vidéo ${o.kind} de ${Math.round(o.to - o.from)} s (échelle ${o.scale})`);
  const p = M.project;
  const W = even(p.width * o.scale), H = even(p.height * o.scale);
  let cancelled = false;
  // dans l'appli : on choisit le fichier d'abord, puis la vidéo y est écrite au fil de l'export
  // (avant, tout le film restait en mémoire jusqu'à la fin, puis était recopié : manque de mémoire sur un long film)
  const name = `${safe()}.${o.kind}`;
  let path = null;
  if (isTauri && fastAvailable()) {
    path = await pickSavePath(name, [{ name: `Vidéo ${o.kind.toUpperCase()}`, extensions: [o.kind] }], forcedPath);
    if (!path) return toast('Export annulé');
  }
  const pr2 = progress('Export vidéo', { onCancel: () => (cancelled = true) });
  pr2.set(0, 'Préparation de l’export rapide…');
  const t0 = performance.now();
  let res;
  try {
    if (path) await writeAt(path, new Uint8Array(0), 0, true);
    res = await encodeVideo({ ...o, W, H, ...(path ? { write: (bytes, pos) => writeAt(path, bytes, pos) } : {}) }, { isCancelled: () => cancelled, onProgress: (q, s) => pr2.set(q, etape(s)) });
  } catch (e) {
    pr2.close();
    if (e instanceof Cancelled) return toast('Export annulé');
    console.error(e);
    return realtimeFallback(path, o, e.message || String(e));
  }
  pr2.close();
  if (!res) return realtimeFallback(path, o, fastAvailable() ? `aucun encodeur ${o.kind.toUpperCase()} disponible` : 'encodeur vidéo absent');
  const took = (performance.now() - t0) / 1000;
  const extra = ` en ${dureeTxt(took)} (${vitesseTxt((o.to - o.from) / took)})`;
  if (res.written) {
    toast(`Exporté : ${name}${extra}`, 'ok', 6000);
    return path;
  }
  return save(res.bytes, name, `Vidéo ${o.kind.toUpperCase()}`, o.kind, extra);
}

/** Ancien export : on lit le montage et on l'enregistre pendant la lecture (aussi long que la vidéo) */
export async function exportVideoRealtime(o) {
  const mime = videoMime(o.kind);
  if (!mime) throw new Error(`${o.kind.toUpperCase()} non supporté sur ce PC`);
  const p = M.project;
  const W = even(p.width * o.scale), H = even(p.height * o.scale);
  const cv = makeCanvas(W, H);
  const ctx = cv.getContext('2d');
  const stream = cv.captureStream(o.fps);
  const tracks = [...stream.getVideoTracks()];
  const { actx, master } = audio();
  let dest = null;
  if (o.sound) {
    dest = actx.createMediaStreamDestination();
    master.connect(dest);
    tracks.push(...dest.stream.getAudioTracks());
  }
  // dans l'appli : écrit dans le fichier au fil de l'enregistrement (rien n'est gardé en mémoire)
  const name = `${safe()}.${o.kind}`;
  let path = null, disk = null;
  if (isTauri) {
    path = await pickSavePath(name, [{ name: `Vidéo ${o.kind.toUpperCase()}`, extensions: [o.kind] }], forcedPath);
    if (!path) { if (dest) master.disconnect(dest); return toast('Export annulé'); }
    await writeAt(path, new Uint8Array(0), 0, true);
    disk = recorderToDisk((b, at) => writeAt(path, b, at), mime.includes('webm'));
  }
  const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, videoBitsPerSecond: o.bitrate, audioBitsPerSecond: 192000 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && (disk ? disk.push(e.data) : chunks.push(e.data));
  const stopped = new Promise((r) => (rec.onstop = r));
  let cancelled = false;
  const pr = progress('Export vidéo (temps réel)', { onCancel: () => (cancelled = true) });
  pr.set(0, 'Préparation…');
  await settle(o.from);
  renderFrame(ctx, o.from, W, H);
  await sleep(150);
  rec.start(250);
  const len = o.to - o.from;
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      const t = o.from + (performance.now() - t0) / 1000;
      if (t >= o.to || cancelled) return resolve();
      M.time = t;
      syncMedia(t, true);
      renderFrame(ctx, t, W, H);
      hooks.redraw();
      pr.set((t - o.from) / len, `Enregistrement en temps réel… ${fmtTime(t - o.from)} / ${fmtTime(len)} (garde la fenêtre ouverte)`);
      requestAnimationFrame(tick);
    };
    tick();
  });
  syncMedia(o.to, false);
  renderFrame(ctx, Math.max(o.from, o.to - 0.001), W, H);
  await sleep(120);
  rec.stop();
  await stopped;
  if (dest) master.disconnect(dest);
  if (cancelled) {
    await disk?.finish(0).catch(() => {});
    pr.close();
    return toast('Export annulé');
  }
  pr.set(1, 'Enregistrement du fichier…');
  if (disk) {
    try { await disk.finish(len * 1000); } finally { pr.close(); }
    toast(`Exporté : ${name}`, 'ok', 2600);
    return path;
  }
  const blob = new Blob(chunks, { type: mime });
  let bytes = new Uint8Array(await blob.arrayBuffer());
  if (mime.includes('webm')) bytes = fixWebmDuration(bytes, len * 1000);
  pr.close();
  return save(bytes, name, `Vidéo ${o.kind.toUpperCase()}`, o.kind);
}

export async function exportGif(o) {
  const p = M.project;
  const W = even(o.gifWidth), H = even((o.gifWidth * p.height) / p.width);
  const frames = [];
  let cancelled = false;
  const pr = progress('Export GIF', { onCancel: () => (cancelled = true) });
  try {
    await renderFrames({
      from: o.from, to: o.to, fps: o.gifFps, W, H, willRead: true, isCancelled: () => cancelled,
      onFrame: (cv) => { frames.push({ data: cv.getContext('2d').getImageData(0, 0, W, H).data, delay: 1000 / o.gifFps }); },
      onProgress: (q, s) => pr.set(q * 0.5, `Images… ${s.k}/${s.n}`),
    });
  } catch (e) {
    pr.close();
    if (e instanceof Cancelled) return toast('Export annulé');
    throw e;
  }
  const bytes = await encodeGIF(frames, W, H, { loop: o.loop, onProgress: (q) => pr.set(0.5 + q * 0.5, `Encodage du GIF… ${Math.round(q * 100)} %`) });
  pr.close();
  return save(bytes, `${safe()}.gif`, 'GIF animé', 'gif');
}

export async function exportImage(o) {
  const p = M.project;
  const W = even(p.width * o.scale), H = even(p.height * o.scale);
  const cv = makeCanvas(W, H);
  await settle(M.time);
  renderFrame(cv.getContext('2d'), M.time, W, H);
  return save(await canvasToBytes(cv), `${safe()}_${fmtTime(M.time).replace(/[:.]/g, '-')}.png`, 'Image PNG', 'png');
}
