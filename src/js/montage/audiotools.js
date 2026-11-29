// Mode Montage : outils audio (bruitages générés, changeur de voix, normalisation, réduction du bruit,
// détection du rythme, isolation de la voix / karaoké). Tout est calculé dans l'appli, sans Internet ni IA.
import { M, makeClip, commit, clipEnd } from './model.js';
import { addMedia } from './media.js';
import { addMediaClip, trackFor } from './edit.js';
import { wsola } from './fastexport.js';
import { toast, progress } from '../dialogs.js';
import { freeStart } from './model.js';

const SR = 48000;

// ---------------------------------------------------------- WAV
export function encodeWav(chans, sr = SR) {
  const n = chans[0].length, nc = chans.length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * nc * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Uint8Array(buf);
}
const bufChans = (b) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));

// ---------------------------------------------------------- bruitages générés
const noiseBuf = (ac, sec) => { const b = ac.createBuffer(1, Math.ceil(sec * ac.sampleRate), ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return b; };
function env(ac, node, t0, a, peak, d, end = 0.0001) { const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(peak, t0 + a); g.gain.exponentialRampToValueAtTime(end, t0 + a + d); node.connect(g); return g; }
export const SFX = [
  ['whoosh', '💨', 'Whoosh', 0.9, (ac) => { const n = ac.createBufferSource(); n.buffer = noiseBuf(ac, 1); const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2; f.frequency.setValueAtTime(300, 0); f.frequency.exponentialRampToValueAtTime(4000, 0.45); f.frequency.exponentialRampToValueAtTime(600, 0.9); n.connect(f); env(ac, f, 0, 0.4, 0.9, 0.5).connect(ac.destination); n.start(); }],
  ['impact', '💥', 'Impact', 1.2, (ac) => { const o = ac.createOscillator(); o.frequency.setValueAtTime(140, 0); o.frequency.exponentialRampToValueAtTime(35, 0.6); env(ac, o, 0, 0.005, 1, 1.1).connect(ac.destination); o.start(); const n = ac.createBufferSource(); n.buffer = noiseBuf(ac, 0.4); const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2500; n.connect(f); env(ac, f, 0, 0.002, 0.7, 0.25).connect(ac.destination); n.start(); }],
  ['riser', '📈', 'Montée (riser)', 3, (ac) => { const n = ac.createBufferSource(); n.buffer = noiseBuf(ac, 3); const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3; f.frequency.setValueAtTime(200, 0); f.frequency.exponentialRampToValueAtTime(8000, 2.9); n.connect(f); const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(110, 0); o.frequency.exponentialRampToValueAtTime(880, 2.9); const og = ac.createGain(); og.gain.value = 0.12; o.connect(og); const g = ac.createGain(); g.gain.setValueAtTime(0.0001, 0); g.gain.exponentialRampToValueAtTime(0.9, 2.85); g.gain.linearRampToValueAtTime(0, 3); f.connect(g); og.connect(g); g.connect(ac.destination); n.start(); o.start(); }],
  ['boom', '🎆', 'Boum grave', 1.6, (ac) => { const o = ac.createOscillator(); o.frequency.setValueAtTime(70, 0); o.frequency.exponentialRampToValueAtTime(28, 1.4); const sh = ac.createWaveShaper(); const cu = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; cu[i] = Math.tanh(x * 3); } sh.curve = cu; o.connect(sh); env(ac, sh, 0, 0.01, 1, 1.5).connect(ac.destination); o.start(); }],
  ['pop', '🫧', 'Pop', 0.25, (ac) => { const o = ac.createOscillator(); o.frequency.setValueAtTime(900, 0); o.frequency.exponentialRampToValueAtTime(220, 0.12); env(ac, o, 0, 0.003, 0.8, 0.2).connect(ac.destination); o.start(); }],
  ['ding', '🔔', 'Ding', 1.5, (ac) => { for (const [fq, a] of [[1318, 0.6], [2636, 0.25], [3954, 0.12]]) { const o = ac.createOscillator(); o.frequency.value = fq; env(ac, o, 0, 0.004, a, 1.4).connect(ac.destination); o.start(); } }],
  ['clic', '🖱️', 'Clic', 0.1, (ac) => { const n = ac.createBufferSource(); n.buffer = noiseBuf(ac, 0.05); const f = ac.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2000; n.connect(f); env(ac, f, 0, 0.001, 0.9, 0.04).connect(ac.destination); n.start(); }],
  ['laser', '🔫', 'Laser', 0.5, (ac) => { const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(2400, 0); o.frequency.exponentialRampToValueAtTime(120, 0.45); const f = ac.createBiquadFilter(); f.frequency.value = 3000; o.connect(f); env(ac, f, 0, 0.005, 0.5, 0.45).connect(ac.destination); o.start(); }],
  ['piece', '🪙', 'Pièce', 0.6, (ac) => { [[988, 0], [1319, 0.08]].forEach(([fq, t]) => { const o = ac.createOscillator(); o.type = 'square'; o.frequency.value = fq; const g = ac.createGain(); g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.45); o.connect(g).connect(ac.destination); o.start(); }); }],
  ['glitch', '👾', 'Glitch', 0.6, (ac) => { for (let i = 0; i < 10; i++) { const o = ac.createOscillator(); o.type = 'square'; o.frequency.value = 80 + Math.random() * 2000; const g = ac.createGain(); const t = i * 0.055; g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.25, t); g.gain.setValueAtTime(0, t + 0.03 + Math.random() * 0.03); o.connect(g).connect(ac.destination); o.start(); } }],
  ['magie', '✨', 'Magie', 1.6, (ac) => { [1047, 1319, 1568, 2093, 2637].forEach((fq, i) => { const o = ac.createOscillator(); o.frequency.value = fq; const t = i * 0.09; const g = ac.createGain(); g.gain.setValueAtTime(0.0001, 0); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 1); o.connect(g).connect(ac.destination); o.start(); }); }],
  ['tic-tac', '⏱️', 'Tic-tac', 2, (ac) => { for (let i = 0; i < 4; i++) { const o = ac.createOscillator(); o.frequency.value = i % 2 ? 1800 : 2400; const g = ac.createGain(); const t = i * 0.5; g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.04); o.connect(g).connect(ac.destination); o.start(); } }],
  ['erreur', '⛔', 'Erreur (buzz)', 0.6, (ac) => { const o = ac.createOscillator(); o.type = 'square'; o.frequency.value = 140; const g = ac.createGain(); g.gain.setValueAtTime(0.3, 0); g.gain.setValueAtTime(0, 0.22); g.gain.setValueAtTime(0.3, 0.3); g.gain.setValueAtTime(0, 0.55); o.connect(g).connect(ac.destination); o.start(); }],
  ['applaudissements', '👏', 'Applaudissements', 3, (ac) => { for (let i = 0; i < 160; i++) { const n = ac.createBufferSource(); n.buffer = noiseBuf(ac, 0.06); const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1200 + Math.random() * 1800; f.Q.value = 0.8; n.connect(f); const t = Math.random() * 2.8; const g = ac.createGain(); g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.25 * (1 - t / 3.2), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05); f.connect(g).connect(ac.destination); n.start(t); } }],
];
async function renderSfx(i) {
  const [, , , dur, build] = SFX[i];
  const ac = new OfflineAudioContext(1, Math.ceil(dur * SR), SR);
  build(ac);
  return ac.startRendering();
}
export async function previewSfx(i) {
  const b = await renderSfx(i);
  const ac = new AudioContext(), s = ac.createBufferSource();
  s.buffer = b; s.connect(ac.destination); s.start();
  s.onended = () => ac.close();
}
export async function addSfx(i) {
  const b = await renderSfx(i);
  const m = await addMedia({ name: `${SFX[i][2]}.wav`, bytes: encodeWav([b.getChannelData(0)]) });
  addMediaClip(m, { start: M.time });
  toast(`Bruitage « ${SFX[i][2]} » ajouté ${SFX[i][1]}`, 'ok');
}

// ---------------------------------------------------------- lire le son d'un clip
async function clipAudio(c) {
  const rt = M.media.get(c.media);
  if (!rt?.bytes) throw new Error('média introuvable');
  let buf;
  try { buf = await new OfflineAudioContext(2, 1, SR).decodeAudioData(rt.bytes.slice().buffer); } catch { throw new Error('ce clip n’a pas de son'); }
  const s = Math.max(0, Math.round(c.in * SR)), n = Math.max(1, Math.min(buf.length - s, Math.round(c.duration * c.speed * SR)));
  return { buf, chans: bufChans(buf).map((d) => d.slice(s, s + n)), n };
}
/** Remplace le son du clip par une version traitée (fichier WAV ajouté au projet) */
async function bake(c, chans, label) {
  const m = await addMedia({ name: `${label} – ${(c.name || 'son').replace(/^🎵 /, '')}.wav`, bytes: encodeWav(chans) });
  if (c.type === 'audio') {
    c.media = m.id; c.in = 0; c.name = `${label} – ${c.name.replace(/^.+ – /, '')}`;
  } else {
    const tr = trackFor('audio', null, c.start, c.duration);
    const a = makeClip('audio', tr.id, { media: m.id, name: `🎵 ${label}`, start: c.start, duration: c.duration, speed: c.speed, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut });
    a.start = freeStart(tr.id, c.start, c.duration);
    M.project.clips.push(a);
    c.muted = true;
  }
  commit();
}
const withProgress = async (title, fn) => { const pr = progress(title); pr.set(0.3, 'Calcul…'); try { await new Promise((r) => setTimeout(r, 30)); return await fn(); } finally { pr.close(); } };

// ---------------------------------------------------------- changeur de voix
function pitchShift(chans, semis) {
  const r = 2 ** (semis / 12), n = chans[0].length, longer = Math.round(n * r);
  const st = wsola(chans, 1 / r, longer); // même hauteur, durée × r
  return st.map((d) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i * r, j = Math.floor(x), f = x - j; o[i] = (d[j] || 0) * (1 - f) + (d[j + 1] || 0) * f; } return o; });
}
async function graph(chans, build) {
  const n = chans[0].length, ac = new OfflineAudioContext(chans.length, n, SR);
  const b = ac.createBuffer(chans.length, n, SR);
  chans.forEach((d, i) => b.copyToChannel(d, i));
  const src = ac.createBufferSource();
  src.buffer = b;
  build(ac, src, ac.destination);
  src.start();
  return bufChans(await ac.startRendering());
}
const impulse = (ac, sec, decay) => { const b = ac.createBuffer(2, Math.ceil(sec * SR), SR); for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** decay; } return b; };
export const VOICES = {
  grave: ['🐻 Voix grave', (ch) => pitchShift(ch, -5)],
  aigue: ['🐿️ Voix aiguë', (ch) => pitchShift(ch, 6)],
  monstre: ['👹 Monstre', async (ch) => graph(pitchShift(ch, -9), (ac, s, out) => { const d = ac.createWaveShaper(); const cu = new Float32Array(256); for (let i = 0; i < 256; i++) cu[i] = Math.tanh((i / 128 - 1) * 2.5); d.curve = cu; s.connect(d).connect(out); })],
  robot: ['🤖 Robot', (ch) => graph(ch, (ac, s, out) => { const o = ac.createOscillator(); o.frequency.value = 55; const g = ac.createGain(); g.gain.value = 0; o.connect(g.gain); s.connect(g).connect(out); o.start(); })],
  echo: ['🏔️ Écho', (ch) => graph(ch, (ac, s, out) => { const d = ac.createDelay(1); d.delayTime.value = 0.32; const fb = ac.createGain(); fb.gain.value = 0.42; s.connect(out); s.connect(d); d.connect(fb).connect(d); d.connect(out); })],
  cathedrale: ['⛪ Cathédrale', (ch) => graph(ch, (ac, s, out) => { const cv = ac.createConvolver(); cv.buffer = impulse(ac, 3, 3); const w = ac.createGain(); w.gain.value = 0.6; s.connect(out); s.connect(cv).connect(w).connect(out); })],
  telephone: ['☎️ Téléphone', (ch) => graph(ch, (ac, s, out) => { const h = ac.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = 400; const l = ac.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = 3200; const d = ac.createWaveShaper(); const cu = new Float32Array(256); for (let i = 0; i < 256; i++) cu[i] = Math.tanh((i / 128 - 1) * 1.8); d.curve = cu; s.connect(h).connect(l).connect(d).connect(out); })],
  radio: ['📻 Vieille radio', (ch) => graph(ch, (ac, s, out) => { const h = ac.createBiquadFilter(); h.type = 'bandpass'; h.frequency.value = 1500; h.Q.value = 0.7; s.connect(h).connect(out); const n = ac.createBufferSource(); n.buffer = noiseBuf(ac, ch[0].length / SR); const g = ac.createGain(); g.gain.value = 0.02; n.connect(g).connect(out); n.start(); })],
  alien: ['👽 Extraterrestre', async (ch) => graph(pitchShift(ch, 4), (ac, s, out) => { const d = ac.createDelay(0.05); d.delayTime.value = 0.012; const o = ac.createOscillator(); o.frequency.value = 6; const og = ac.createGain(); og.gain.value = 0.006; o.connect(og).connect(d.delayTime); s.connect(d).connect(out); s.connect(out); o.start(); })],
};
export async function changeVoice(c, key) {
  const [label, fn] = VOICES[key];
  try {
    await withProgress('Changeur de voix', async () => { const { chans } = await clipAudio(c); await bake(c, await fn(chans), label.replace(/^\S+ /, '')); });
    toast(`${label} appliquée ✔ (annuler avec Ctrl+Z)`, 'ok');
  } catch (e) { toast('Impossible : ' + (e.message || e), 'error'); }
}

// ---------------------------------------------------------- normalisation, réduction du bruit
export async function normalize(c) {
  try {
    const { chans } = await clipAudio(c);
    let peak = 0;
    for (const d of chans) for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
    if (peak < 1e-4) return toast('Ce son est silencieux');
    c.volume = Math.min(3, 0.95 / peak);
    commit();
    toast(`Volume normalisé : ${Math.round(c.volume * 100)} % (pic à −0,5 dB) 🔊`, 'ok');
  } catch (e) { toast('Impossible : ' + (e.message || e), 'error'); }
}
export async function denoise(c) {
  try {
    await withProgress('Réduction du bruit', async () => {
      const { chans } = await clipAudio(c);
      const filt = await graph(chans, (ac, s, out) => { const h = ac.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = 90; const l = ac.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = 9000; s.connect(h).connect(l).connect(out); });
      // porte de bruit douce : on estime le niveau du bruit de fond (les 15 % de moments les plus calmes)
      const win = 1024, n = filt[0].length, rms = [];
      for (let i = 0; i < n; i += win) { let s = 0; for (const d of filt) for (let j = i; j < Math.min(n, i + win); j++) s += d[j] * d[j]; rms.push(Math.sqrt(s / (win * filt.length))); }
      const sorted = [...rms].sort((a, b) => a - b), floor = sorted[Math.floor(sorted.length * 0.15)] || 0, th = floor * 2.5 + 1e-4;
      let g = 1;
      const gains = rms.map((r) => (r < th ? Math.max(0.08, (r / th) ** 2) : 1));
      for (let i = 0; i < n; i++) { const target = gains[Math.floor(i / win)]; g += (target - g) * (target < g ? 0.0015 : 0.01); for (const d of filt) d[i] *= g; }
      await bake(c, filt, 'Sans bruit');
    });
    toast('Bruit de fond réduit ✔ (annuler avec Ctrl+Z)', 'ok');
  } catch (e) { toast('Impossible : ' + (e.message || e), 'error'); }
}

// ---------------------------------------------------------- détection du rythme → marqueurs
export async function detectBeats(c) {
  try {
    const { chans, n } = await clipAudio(c);
    const low = await graph(chans, (ac, s, out) => { const l = ac.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = 160; s.connect(l).connect(out); });
    const hop = 512, e = [];
    for (let i = 0; i < n; i += hop) { let s = 0; for (const d of low) for (let j = i; j < Math.min(n, i + hop); j++) s += d[j] * d[j]; e.push(s); }
    const beats = [];
    let last = -1e9;
    for (let i = 8; i < e.length - 1; i++) {
      let avg = 0;
      for (let j = i - 8; j < i; j++) avg += e[j];
      avg /= 8;
      const t = (i * hop) / SR;
      if (e[i] > avg * 1.6 && e[i] >= e[i - 1] && e[i] >= e[i + 1] && e[i] > 1e-3 && t - last > 0.25) { beats.push(t); last = t; }
    }
    if (!beats.length) return toast('Aucun temps fort trouvé dans ce son 🤷');
    const gaps = beats.slice(1).map((t, i) => t - beats[i]).sort((a, b) => a - b), med = gaps[Math.floor(gaps.length / 2)] || 0;
    const marks = beats.map((t) => +(c.start + t / c.speed).toFixed(3)).filter((t) => t <= clipEnd(c));
    M.project.markers = [...new Set([...M.project.markers, ...marks])].sort((a, b) => a - b);
    commit();
    toast(`${marks.length} temps forts détectés${med ? ` (≈ ${Math.round(60 / med)} BPM)` : ''} → marqueurs ajoutés : les clips s'y aimantent 🥁`, 'ok', 6000);
  } catch (e) { toast('Impossible : ' + (e.message || e), 'error'); }
}

// ---------------------------------------------------------- voix seule / karaoké (son stéréo)
export async function splitVocals(c, keep) {
  try {
    await withProgress(keep === 'voix' ? 'Isolation de la voix' : 'Karaoké', async () => {
      const { chans } = await clipAudio(c);
      if (chans.length < 2) throw new Error('il faut un son stéréo');
      const [L, R] = chans, n = L.length;
      let out;
      if (keep === 'voix') {
        const mid = new Float32Array(n);
        for (let i = 0; i < n; i++) mid[i] = (L[i] + R[i]) * 0.5; // le centre de l'image stéréo
        out = await graph([mid], (ac, s, o) => { const h = ac.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = 150; const l = ac.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = 7000; s.connect(h).connect(l).connect(o); });
      } else {
        // la voix est en général au centre : on la retire en soustrayant les deux canaux (en gardant les basses)
        const side = new Float32Array(n), bass = await graph([L.map((v, i) => (v + R[i]) * 0.5)], (ac, s, o) => { const l = ac.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = 140; s.connect(l).connect(o); });
        for (let i = 0; i < n; i++) side[i] = (L[i] - R[i]) * 0.9 + bass[0][i];
        out = [side, side.slice()];
      }
      await bake(c, out, keep === 'voix' ? 'Voix seule' : 'Karaoké');
    });
    toast(keep === 'voix' ? 'Voix isolée ✔ (résultat variable selon le mixage)' : 'Version karaoké créée ✔ (résultat variable selon le mixage)', 'ok', 5000);
  } catch (e) { toast('Impossible : ' + (e.message || e), 'error'); }
}
