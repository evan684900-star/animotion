// Son d'un média lu morceau par morceau, directement depuis son Blob ou son fichier sur le disque.
// media = { blob } ou { url } (le « rt » d'un média du montage).
// decodeAudioData demande le fichier ENTIER en mémoire (une vidéo de 3 min = plusieurs centaines de Mo,
// en plus de la copie déjà gardée) : de quoi faire planter l'appli. Ici, seule la piste son passe en mémoire.
import { mediaSource, urlSize, readRange } from './media.js';
let MB = null;
const lib = async () => (MB ||= await import('../vendor/mediabunny.min.mjs'));
const BIG = 150e6; // au-delà, on évite l'ancienne méthode (fichier entier en mémoire)

/** Parcourt la piste son : onBuffer(AudioBuffer, débutEnSecondes). Renvoie false s'il n'y a pas de son lisible. */
async function eachBuffer(media, onBuffer) {
  if (typeof AudioDecoder !== 'function') return false;
  const B = await lib();
  const input = new B.Input({ source: mediaSource(B, media), formats: B.ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return false;
    const sink = new B.AudioBufferSink(track);
    let any = false;
    for await (const { buffer, timestamp } of sink.buffers()) {
      any = true;
      onBuffer(buffer, Math.max(0, timestamp));
    }
    return any;
  } finally {
    input.dispose?.();
  }
}

/** Forme d'onde : { rate, data, duration } (pics par seconde), ou null */
export async function streamPeaks(media, rate = 60) {
  try {
    let data = new Float32Array(rate * 60), end = 0;
    const ok = await eachBuffer(media, (buf, t0) => {
      const ch = buf.getChannelData(0), sr = buf.sampleRate;
      for (let i = 0; i < ch.length; i++) {
        const k = Math.floor((t0 + i / sr) * rate);
        if (k >= data.length) { const n = new Float32Array(Math.max(k + 1, data.length * 2)); n.set(data); data = n; }
        const v = Math.abs(ch[i]);
        if (v > data[k]) data[k] = v;
        if (k + 1 > end) end = k + 1;
      }
    });
    if (ok) return { rate, data: data.slice(0, end), duration: end / rate };
  } catch {}
  return fallback(media, (buf) => {
    const ch = buf.getChannelData(0), per = Math.max(1, Math.floor(buf.sampleRate / rate));
    const data = new Float32Array(Math.ceil(ch.length / per));
    for (let i = 0; i < data.length; i++) {
      let m = 0;
      for (let j = i * per, e = Math.min(ch.length, j + per); j < e; j++) { const v = Math.abs(ch[j]); if (v > m) m = v; }
      data[i] = m;
    }
    return { rate, data, duration: buf.duration };
  }, true);
}

/** Tout le son décodé, à la fréquence sr (comme decodeAudioData), ou null s'il n'y en a pas */
export async function streamPCM(media, sr) {
  try {
    const parts = [];
    let rate = 0, chans = 0, len = 0;
    const ok = await eachBuffer(media, (buf, t0) => {
      rate ||= buf.sampleRate;
      chans = Math.max(chans, buf.numberOfChannels);
      const at = Math.round(t0 * rate);
      parts.push({ buf, at });
      len = Math.max(len, at + buf.length);
    });
    if (ok && len) {
      const all = new AudioBuffer({ numberOfChannels: chans, length: len, sampleRate: rate });
      for (const { buf, at } of parts) {
        for (let c = 0; c < chans; c++) all.copyToChannel(buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)), c, at);
      }
      parts.length = 0;
      if (rate === sr) return all;
      // même fréquence que decodeAudioData : on rééchantillonne
      const ac = new OfflineAudioContext(chans, Math.max(1, Math.round((len * sr) / rate)), sr);
      const node = ac.createBufferSource();
      node.buffer = all;
      node.connect(ac.destination);
      node.start();
      return await ac.startRendering();
    }
  } catch {}
  return fallback(media, (buf) => buf, false, sr);
}

/** Ancienne méthode (fichier entier) : seulement si le lecteur par morceaux n'a pas su lire ce format */
async function fallback(media, fn, skipIfBig, sr = 44100) {
  try {
    let data;
    if (media.blob) {
      if (skipIfBig && media.blob.size > BIG) return null;
      data = await media.blob.arrayBuffer();
    } else {
      // jamais de demande du fichier entier (voir media.js) : la taille d'abord, puis la lecture par morceaux
      const size = await urlSize(media.url);
      if (skipIfBig && size > BIG) return null;
      data = (await readRange(media.url, 0, size)).buffer;
    }
    return fn(await new OfflineAudioContext(2, 1, sr).decodeAudioData(data));
  } catch {
    return null;
  }
}
