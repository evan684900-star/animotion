import { app, store } from './state.js';
import { compositeFrame } from './render.js';
import { encodeGIF } from './gif.js';
import { makeZip } from './zip.js';
import { saveFile, logActivity, isTauri, pickSavePath, writeAt } from './platform.js';
import { progress, toast } from './dialogs.js';
import { commitFloating } from './tools.js';
import { backupNow } from './recovery.js';
import { canvasToBytes, makeCanvas, sleep } from './util.js';
import { fixWebmDuration, recorderToDisk } from './montage/webm.js';

export const baseName = () => (app.fileName && app.fileName !== 'Sans titre' ? app.fileName : 'animation').replace(/[\\/:*?"<>|]/g, '_');

/** Options d'export par défaut (celles de la fenêtre d'export, mémorisées) */
export function exportOptions(over = {}) {
  const d = app.doc;
  const saved = store('exportOpts') || {};
  const o = {
    scale: app.render.scale,
    transparent: app.render.transparent,
    bg: app.render.bg,
    loop: app.render.gifLoop,
    speed: 1,
    repeat: 1,
    cols: 0,
    padding: 0,
    json: false,
    prefix: baseName(),
    ...saved,
    from: 0,
    to: d.frames.length - 1,
    frame: app.frameIndex,
    ...over,
  };
  o.from = Math.max(0, Math.min(d.frames.length - 1, Math.round(o.from)));
  o.to = Math.max(o.from, Math.min(d.frames.length - 1, Math.round(o.to)));
  o.frame = Math.max(0, Math.min(d.frames.length - 1, Math.round(o.frame)));
  o.speed = o.speed > 0 ? o.speed : 1;
  return o;
}

const indices = (o) => Array.from({ length: o.to - o.from + 1 }, (_, k) => o.from + k);
const frameCanvas = (i, o, forceBg = null) => compositeFrame(app.doc, i, o.scale, forceBg || (o.transparent ? null : o.bg));
export const outSize = (o) => [Math.max(1, Math.round(app.doc.width * o.scale)), Math.max(1, Math.round(app.doc.height * o.scale))];

// Chemin imposé (ex. demandé par Claude) : pas de boîte de dialogue
let target = null, lastSaved = null, lastError = null;

async function save(bytes, name, label, ext) {
  const p = await saveFile(bytes, name, [{ name: label, extensions: [ext] }], target);
  lastSaved = p;
  if (p) toast(`Exporté : ${name}`, 'ok');
  return p;
}

async function guarded(title, fn) {
  commitFloating();
  await backupNow(); // copie de secours à jour avant une opération lourde
  logActivity(`${title} (${app.doc?.width}×${app.doc?.height}, ${app.doc?.frames.length} frames, ${app.doc?.layers.length} calques)`);
  const pr = progress(title);
  try {
    return await fn(pr);
  } catch (err) {
    console.error(err);
    lastError = err;
    toast('Erreur pendant l’export : ' + (err.message || err), 'error', 6000);
  } finally {
    pr.close();
  }
}

/** Lance un export vers un chemin précis (sans dialogue). Renvoie le chemin écrit, ou lève l'erreur. */
export async function exportTo(path, fn) {
  target = path;
  lastSaved = null;
  lastError = null;
  try {
    await fn();
  } finally {
    target = null;
  }
  if (lastError) throw lastError;
  return lastSaved;
}

export function exportPNG(over = {}) {
  const o = exportOptions(over);
  return guarded('Export PNG', async () => {
    const bytes = await canvasToBytes(frameCanvas(o.frame, o));
    return save(bytes, `${o.prefix}_frame${o.frame + 1}.png`, 'Image PNG', 'png');
  });
}

export function exportGIF(over = {}) {
  const o = exportOptions(over);
  return guarded('Export GIF', async (pr) => {
    const d = app.doc;
    const list = indices(o);
    const frames = [];
    let w = 0, h = 0;
    for (const [k, i] of list.entries()) {
      const c = frameCanvas(i, o);
      w = c.width;
      h = c.height;
      frames.push({ data: c.getContext('2d').getImageData(0, 0, w, h).data, delay: d.duration(i) / o.speed });
      pr.set((k / list.length) * 0.25, `Préparation des frames… ${k + 1}/${list.length}`);
      await sleep(0);
    }
    const bytes = await encodeGIF(frames, w, h, {
      loop: o.loop,
      onProgress: (p) => pr.set(0.25 + p * 0.75, `Encodage du GIF… ${Math.round(p * 100)} %`),
    });
    return save(bytes, `${o.prefix}.gif`, 'GIF animé', 'gif');
  });
}

export function exportSequence(over = {}) {
  const o = exportOptions(over);
  return guarded('Export séquence PNG', async (pr) => {
    const list = indices(o);
    const files = [];
    for (const [k, i] of list.entries()) {
      files.push({ name: `${o.prefix}_${String(k + 1).padStart(4, '0')}.png`, data: await canvasToBytes(frameCanvas(i, o)) });
      pr.set((k + 1) / list.length, `Frame ${k + 1}/${list.length}`);
    }
    return save(makeZip(files), `${o.prefix}_frames.zip`, 'Archive ZIP', 'zip');
  });
}

export function sheetLayout(o) {
  const n = o.to - o.from + 1;
  const cols = o.cols > 0 ? Math.min(o.cols, n) : n <= 8 ? n : Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const [fw, fh] = outSize(o);
  const pad = Math.max(0, Math.round(o.padding));
  return { n, cols, rows, fw, fh, pad, w: cols * fw + (cols - 1) * pad, h: rows * fh + (rows - 1) * pad };
}

export function exportSpritesheet(over = {}) {
  const o = exportOptions(over);
  return guarded('Export spritesheet', async (pr) => {
    const L = sheetLayout(o);
    const sheet = makeCanvas(L.w, L.h);
    const ctx = sheet.getContext('2d');
    if (!o.transparent) {
      ctx.fillStyle = o.bg;
      ctx.fillRect(0, 0, L.w, L.h);
    }
    const meta = [];
    for (const [k, i] of indices(o).entries()) {
      const x = (k % L.cols) * (L.fw + L.pad), y = Math.floor(k / L.cols) * (L.fh + L.pad);
      ctx.drawImage(frameCanvas(i, o), x, y);
      meta.push({ frame: k, x, y, w: L.fw, h: L.fh, duration: Math.round(app.doc.duration(i) / o.speed) });
      pr.set((k + 1) / L.n);
    }
    const png = await canvasToBytes(sheet);
    if (!o.json) return save(png, `${o.prefix}_spritesheet.png`, 'Image PNG', 'png');
    // PNG + description JSON des positions (pour les moteurs de jeu), réunis dans un .zip
    const info = { image: `${o.prefix}_spritesheet.png`, size: { w: L.w, h: L.h }, frameSize: { w: L.fw, h: L.fh }, columns: L.cols, rows: L.rows, padding: L.pad, frames: meta };
    const files = [
      { name: info.image, data: png },
      { name: `${o.prefix}_spritesheet.json`, data: new TextEncoder().encode(JSON.stringify(info, null, 2)) },
    ];
    return save(makeZip(files), `${o.prefix}_spritesheet.zip`, 'Archive ZIP', 'zip');
  });
}

export const videoMime = (kind) =>
  window.MediaRecorder
    ? (kind === 'mp4'
        ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4']
        : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
      ).find((t) => MediaRecorder.isTypeSupported(t))
    : null;

let MB = null;
const mediabunny = async () => (MB ||= await import('./vendor/mediabunny.min.mjs'));
const VCODECS = { mp4: ['avc', 'hevc', 'vp9', 'av1'], webm: ['vp9', 'vp8', 'av1'] };

/**
 * Export vidéo image par image : chaque frame est dessinée puis encodée l'une après l'autre, avec sa durée exacte.
 * Avant, la vidéo était « filmée » en temps réel : toutes les frames étaient préparées en mémoire d'abord (des Go pour
 * une grosse animation en bonne qualité, d'où les plantages), et des images sautaient quand le PC ramait.
 * Dans l'appli, la vidéo est écrite dans le fichier au fil de l'export. Renvoie undefined si l'encodeur manque ici.
 */
async function encodeFrames(kind, o, pr) {
  if (typeof VideoEncoder !== 'function') return undefined;
  const B = await mediabunny();
  const d = app.doc;
  let [w, h] = outSize(o);
  w += w % 2; // les vidéos veulent des dimensions paires
  h += h % 2;
  const bitrate = Math.round(Math.min(40e6, Math.max(4e6, w * h * 6)));
  const codec = await B.getFirstEncodableVideoCodec(VCODECS[kind], { width: w, height: h, bitrate });
  if (!codec) return undefined;
  const name = `${o.prefix}.${kind}`;
  let path = null;
  if (isTauri) {
    path = await pickSavePath(name, [{ name: `Vidéo ${kind.toUpperCase()}`, extensions: [kind] }], target);
    if (!path) return null;
    await writeAt(path, new Uint8Array(0), 0, true);
  }
  let pending = Promise.resolve();
  const output = new B.Output({
    format: kind === 'mp4' ? new B.Mp4OutputFormat({ fastStart: path ? false : 'in-memory' }) : new B.WebMOutputFormat(),
    target: path
      ? new B.StreamTarget(new WritableStream({ write: (ch) => (pending = pending.then(() => writeAt(path, ch.data, ch.position))) }), { chunked: true, chunkSize: 8 * 1024 * 1024 })
      : new B.BufferTarget(),
  });
  const fill = o.transparent ? '#000000' : o.bg;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  const video = new B.CanvasSource(c, { codec, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(video);
  await output.start();
  try {
    const list = indices(o);
    const repeat = Math.max(1, Math.min(50, Math.round(o.repeat)));
    const total = list.length * repeat;
    let t = 0, step = 0, last = performance.now();
    for (let r = 0; r < repeat; r++) {
      for (const i of list) {
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(frameCanvas(i, o, fill), 0, 0); // une seule frame en mémoire à la fois
        const dur = Math.max(1, d.duration(i)) / o.speed / 1000;
        await video.add(t, dur);
        t += dur;
        step++;
        if (performance.now() - last > 100) {
          last = performance.now();
          pr.set(step / total, `Encodage image par image… ${step}/${total}`);
          await sleep(0);
        }
      }
    }
    video.close();
    pr.set(1, 'Finalisation du fichier…');
    await output.finalize();
    await pending;
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  if (path) {
    lastSaved = path;
    toast(`Exporté : ${name}`, 'ok');
    return path;
  }
  return save(new Uint8Array(output.target.buffer), name, `Vidéo ${kind.toUpperCase()}`, kind);
}

export function exportVideo(kind, over = {}) {
  const o0 = exportOptions(over);
  return guarded(`Export vidéo ${kind.toUpperCase()}`, async (pr) => {
    const r = await encodeFrames(kind, o0, pr);
    if (r !== undefined) return r;
    // pas d'encodeur image par image sur ce PC : enregistrement en temps réel, en le disant clairement
    logActivity('Export vidéo : encodeur image par image indisponible, enregistrement en temps réel');
    toast('Encodage image par image impossible sur ce PC : enregistrement en temps réel (des images peuvent sauter si le PC rame)', 'error', 7000);
    return exportVideoRealtime(kind, over, pr);
  });
}

function exportVideoRealtime(kind, over, pr) {
  const mime = videoMime(kind);
  if (!mime) {
    throw new Error(kind === 'mp4' ? 'MP4 non supporté sur ce système, essaie le WebM' : 'WebM non supporté ici');
  }
  const o = exportOptions(over);
  return (async () => {
    const d = app.doc;
    let [w, h] = outSize(o);
    w += w % 2; // les vidéos veulent des dimensions paires
    h += h % 2;
    const fill = o.transparent ? '#000000' : o.bg;
    const list = indices(o);
    // frames dessinées au moment voulu (jamais toutes en mémoire d'un coup)
    const frameAt = (k) => frameCanvas(list[k], o, fill);
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const stream = c.captureStream(0);
    const track = stream.getVideoTracks()[0];
    // dans l'appli : écrit dans le fichier au fil de l'enregistrement (rien n'est gardé en mémoire)
    const name = `${o.prefix}.${kind}`;
    let path = null, disk = null;
    if (isTauri) {
      path = await pickSavePath(name, [{ name: `Vidéo ${kind.toUpperCase()}`, extensions: [kind] }], target);
      if (!path) return null;
      await writeAt(path, new Uint8Array(0), 0, true);
      disk = recorderToDisk((b, at) => writeAt(path, b, at), mime.includes('webm'));
    }
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && (disk ? disk.push(e.data) : chunks.push(e.data));
    const done = new Promise((r) => (rec.onstop = r));
    const draw = (k) => {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(frameAt(k), 0, 0);
      track.requestFrame?.();
    };
    const repeat = Math.max(1, Math.min(50, Math.round(o.repeat)));
    const total = list.length * repeat;
    rec.start(disk ? 1000 : undefined); // un morceau par seconde vers le disque
    let total_ms = 0;
    for (let r = 0, step = 0; r < repeat; r++) {
      for (let k = 0; k < list.length; k++, step++) {
        draw(k);
        pr.set(step / total, `Enregistrement en temps réel… ${step + 1}/${total}`);
        total_ms += d.duration(list[k]) / o.speed;
        await sleep(d.duration(list[k]) / o.speed);
      }
    }
    draw(list.length - 1);
    await sleep(50);
    rec.stop();
    await done;
    if (disk) {
      await disk.finish(total_ms);
      lastSaved = path;
      toast(`Exporté : ${name}`, 'ok');
      return path;
    }
    const blob = new Blob(chunks, { type: mime });
    let bytes = new Uint8Array(await blob.arrayBuffer());
    if (mime.includes('webm')) bytes = fixWebmDuration(bytes, total_ms);
    return save(bytes, name, `Vidéo ${kind.toUpperCase()}`, kind);
  })();
}
