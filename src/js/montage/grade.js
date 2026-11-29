// Mode Montage : étalonnage avancé calculé par la carte graphique (WebGL2)
// exposition, hautes lumières/ombres, blancs/noirs, température/teinte, vibrance, netteté, clarté, grain,
// vignettage, aberration chromatique, HSL (8 couleurs), courbes RVB/R/V/B, roues lift/gamma/gain, LUT .cube
import { M } from './model.js';

export const HSL_COLORS = [['Rouge', 0, '#ff3b3b'], ['Orange', 30, '#ff9a2e'], ['Jaune', 60, '#ffe03b'], ['Vert', 120, '#3bd16f'], ['Cyan', 180, '#2ee6e6'], ['Bleu', 230, '#3b6cff'], ['Violet', 275, '#9b5bff'], ['Magenta', 320, '#ff4fd8']];
export const GRADE = () => ({
  exposure: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, vibrance: 0,
  sharpen: 0, clarity: 0, grain: 0, vignette: 0, aberration: 0,
  hsl: HSL_COLORS.map(() => [0, 0, 0]),
  curves: { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
  wheels: { lift: { x: 0, y: 0, l: 0 }, gamma: { x: 0, y: 0, l: 0 }, gain: { x: 0, y: 0, l: 0 } },
  lut: null, lutAmount: 100,
});
const SIMPLE = ['exposure', 'highlights', 'shadows', 'whites', 'blacks', 'temperature', 'tint', 'vibrance', 'sharpen', 'clarity', 'grain', 'vignette', 'aberration'];
const identityCurve = (pts) => !pts || (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1);
export function gradeActive(g) {
  if (!g) return false;
  if (SIMPLE.some((k) => g[k])) return true;
  if (g.hsl?.some((v) => v[0] || v[1] || v[2])) return true;
  if (g.curves && Object.values(g.curves).some((c) => !identityCurve(c))) return true;
  if (g.wheels && Object.values(g.wheels).some((w) => w.x || w.y || w.l)) return true;
  return !!(g.lut && M.project?.luts?.[g.lut]);
}

// ---------------------------------------------------------- courbes : interpolation douce (Fritsch-Carlson, sans dépassement)
export function curveTable(pts) {
  const p = [...(pts || [[0, 0], [1, 1]])].sort((a, b) => a[0] - b[0]);
  const n = p.length, out = new Float32Array(256);
  if (n < 2) { for (let i = 0; i < 256; i++) out[i] = i / 255; return out; }
  const dx = [], dy = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx.push(Math.max(1e-6, p[i + 1][0] - p[i][0])); dy.push((p[i + 1][1] - p[i][1]) / dx[i]); }
  m.push(dy[0]);
  for (let i = 1; i < n - 1; i++) m.push(dy[i - 1] * dy[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / dy[i - 1] + (dx[i] + 2 * dx[i - 1]) / dy[i]));
  m.push(dy[n - 2]);
  for (let k = 0; k < 256; k++) {
    const x = k / 255;
    let i = 0;
    while (i < n - 2 && x > p[i + 1][0]) i++;
    if (x <= p[0][0]) { out[k] = p[0][1]; continue; }
    if (x >= p[n - 1][0]) { out[k] = p[n - 1][1]; continue; }
    const h = dx[i], t = (x - p[i][0]) / h, t2 = t * t, t3 = t2 * t;
    out[k] = (2 * t3 - 3 * t2 + 1) * p[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * p[i + 1][1] + (t3 - t2) * h * m[i + 1];
  }
  for (let k = 0; k < 256; k++) out[k] = Math.max(0, Math.min(1, out[k]));
  return out;
}

// ---------------------------------------------------------- LUT .cube
/** Lit un fichier .cube (LUT 3D) : renvoie { size, data: Uint8Array RGB } */
export function parseCube(text) {
  let size = 0;
  const vals = [];
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const up = line.toUpperCase();
    if (up.startsWith('LUT_3D_SIZE')) { size = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up.startsWith('DOMAIN_MIN')) { dmin = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (up.startsWith('DOMAIN_MAX')) { dmax = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]/.test(up)) continue; // TITLE, LUT_1D_SIZE…
    const v = line.split(/\s+/).map(Number);
    if (v.length >= 3 && v.every(Number.isFinite)) vals.push(v[0], v[1], v[2]);
  }
  if (!size || size < 2 || size > 128) throw new Error('ce fichier n’est pas une LUT 3D (.cube)');
  if (vals.length < size ** 3 * 3) throw new Error(`LUT incomplète (${vals.length / 3} valeurs au lieu de ${size ** 3})`);
  const data = new Uint8Array(size ** 3 * 3);
  for (let i = 0; i < data.length; i++) {
    const ch = i % 3;
    data[i] = Math.round(Math.max(0, Math.min(1, (vals[i] - dmin[ch]) / (dmax[ch] - dmin[ch] || 1))) * 255);
  }
  return { size, data };
}
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
/** Range une LUT dans le projet (partagée par tous les clips qui l'utilisent) */
export function addLut(name, parsed) {
  const id = 'lut' + Date.now().toString(36);
  (M.project.luts ||= {})[id] = { name, size: parsed.size, data: b64(parsed.data) };
  return id;
}

// ---------------------------------------------------------- WebGL
const VS = `#version 300 es
in vec2 p; out vec2 v;
void main() { v = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D src; uniform sampler2D curve; uniform sampler3D lut;
uniform vec2 px;
uniform float uExp, uHigh, uShad, uWhite, uBlack, uTemp, uTint, uVib, uSharp, uClar, uGrain, uVig, uAber, uLutAmt, uLutSize, uSeed;
uniform float uHsl[24];
uniform vec3 uLift, uGamma, uGain;
uniform int uHasLut, uHasCurve;
in vec2 v; out vec4 o;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 rgb2hsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), l = (mx + mn) * 0.5, d = mx - mn, h = 0.0, s = 0.0;
  if (d > 1e-5) {
    s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  return vec3(h, s, l);
}
float hue2rgb(float p, float q, float t) {
  t = fract(t);
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 hsl2rgb(vec3 h) {
  if (h.y < 1e-5) return vec3(h.z);
  float q = h.z < 0.5 ? h.z * (1.0 + h.y) : h.z + h.y - h.z * h.y, p = 2.0 * h.z - q;
  return vec3(hue2rgb(p, q, h.x + 1.0 / 3.0), hue2rgb(p, q, h.x), hue2rgb(p, q, h.x - 1.0 / 3.0));
}
const float CENTERS[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 230.0, 275.0, 320.0);
void main() {
  vec2 uv = v;
  vec4 base = texture(src, uv);
  vec3 c = base.rgb;
  if (uAber > 0.0) { vec2 d = (uv - 0.5) * uAber * 0.025; c.r = texture(src, uv + d).r; c.b = texture(src, uv - d).b; }
  if (uSharp > 0.0) {
    vec3 b = (texture(src, uv + vec2(px.x, 0.0)).rgb + texture(src, uv - vec2(px.x, 0.0)).rgb + texture(src, uv + vec2(0.0, px.y)).rgb + texture(src, uv - vec2(0.0, px.y)).rgb) * 0.25;
    c += (c - b) * uSharp * 2.0;
  }
  if (uClar != 0.0) {
    vec2 r = px * 10.0;
    vec3 b = (texture(src, uv + vec2(r.x, 0.0)).rgb + texture(src, uv - vec2(r.x, 0.0)).rgb + texture(src, uv + vec2(0.0, r.y)).rgb + texture(src, uv - vec2(0.0, r.y)).rgb
      + texture(src, uv + r).rgb + texture(src, uv - r).rgb + texture(src, uv + vec2(r.x, -r.y)).rgb + texture(src, uv + vec2(-r.x, r.y)).rgb) * 0.125;
    float m = 1.0 - abs(luma(c) - 0.5) * 2.0;
    c += (c - b) * uClar * 1.2 * m;
  }
  c *= exp2(uExp);
  c *= vec3(1.0 + uTemp * 0.18, 1.0 - uTint * 0.15, 1.0 - uTemp * 0.18);
  float bp = -uBlack * 0.12, wp = 1.0 - uWhite * 0.18;
  c = (c - bp) / max(0.05, wp - bp);
  float L = clamp(luma(c), 0.0, 1.0);
  c += uShad * 0.28 * (1.0 - smoothstep(0.0, 0.55, L));
  c += uHigh * 0.28 * smoothstep(0.45, 1.0, L);
  c = c + uLift * (1.0 - clamp(c, 0.0, 1.0));
  c = pow(max(c, 0.0), 1.0 / max(vec3(0.2), 1.0 + uGamma));
  c = c * (1.0 + uGain);
  if (uVib != 0.0) {
    float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), Lv = luma(c);
    c = mix(vec3(Lv), c, 1.0 + uVib * (1.0 - clamp(mx - mn, 0.0, 1.0)));
  }
  vec3 h = rgb2hsl(clamp(c, 0.0, 1.0));
  float dh = 0.0, ds = 0.0, dl = 0.0, wsum = 0.0;
  for (int i = 0; i < 8; i++) {
    float d = abs(h.x * 360.0 - CENTERS[i]);
    d = min(d, 360.0 - d);
    float w = max(0.0, 1.0 - d / 40.0);
    dh += w * uHsl[i * 3]; ds += w * uHsl[i * 3 + 1]; dl += w * uHsl[i * 3 + 2]; wsum += w;
  }
  if (wsum > 0.0 && h.y > 0.02) {
    float k = min(1.0, h.y * 4.0);
    h.x = fract(h.x + dh * k / 360.0);
    h.y = clamp(h.y * (1.0 + ds * k), 0.0, 1.0);
    h.z = clamp(h.z + dl * 0.3 * k * h.y, 0.0, 1.0);
    c = hsl2rgb(h);
  }
  c = clamp(c, 0.0, 1.0);
  if (uHasCurve == 1) {
    vec3 t = c * (255.0 / 256.0) + 0.5 / 256.0;
    c = vec3(texture(curve, vec2(t.r, 0.5)).r, texture(curve, vec2(t.g, 0.5)).g, texture(curve, vec2(t.b, 0.5)).b);
  }
  if (uHasLut == 1) {
    vec3 n = texture(lut, c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize).rgb;
    c = mix(c, n, uLutAmt);
  }
  if (uVig != 0.0) {
    float vg = smoothstep(0.85, 0.25, length(uv - 0.5) * 1.35);
    if (uVig > 0.0) c *= mix(1.0, vg, uVig); else c = mix(c, vec3(1.0), (1.0 - vg) * -uVig);
  }
  if (uGrain > 0.0) {
    float n = fract(sin(dot(floor(uv / px) + uSeed, vec2(12.9898, 78.233))) * 43758.5453);
    c += (n - 0.5) * uGrain * 0.3;
  }
  o = vec4(clamp(c, 0.0, 1.0), base.a);
}`;

let gl = null, cv = null, prog = null, U = {}, texSrc, texCurve, texLut, lutKey = null, failed = false;
function init() {
  if (gl || failed) return !!gl;
  try {
    cv = document.createElement('canvas');
    gl = cv.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('WebGL2 indisponible');
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['src', 'curve', 'lut', 'px', 'uExp', 'uHigh', 'uShad', 'uWhite', 'uBlack', 'uTemp', 'uTint', 'uVib', 'uSharp', 'uClar', 'uGrain', 'uVig', 'uAber', 'uLutAmt', 'uLutSize', 'uSeed', 'uHsl', 'uLift', 'uGamma', 'uGain', 'uHasLut', 'uHasCurve']) U[n] = gl.getUniformLocation(prog, n);
    const tex = (unit, target = gl.TEXTURE_2D) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target, t);
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(target, w, gl.CLAMP_TO_EDGE);
      return t;
    };
    texSrc = tex(0);
    texCurve = tex(1);
    texLut = tex(2, gl.TEXTURE_3D);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, 2, 2, 2, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(24));
    gl.uniform1i(U.src, 0);
    gl.uniform1i(U.curve, 1);
    gl.uniform1i(U.lut, 2);
    return true;
  } catch (e) {
    console.warn('Étalonnage indisponible :', e);
    failed = true;
    gl = null;
    return false;
  }
}
export const gradeSupported = () => init();

const wheelRGB = (w) => {
  const r = Math.min(1, Math.hypot(w.x, w.y)), a = Math.atan2(w.y, w.x);
  const col = [Math.cos(a), Math.cos(a - (2 * Math.PI) / 3), Math.cos(a + (2 * Math.PI) / 3)].map((v) => v * r * 0.18 + (w.l || 0) * 0.25);
  return col;
};
const curveCache = new Map();
function curveBytes(curves) {
  const key = JSON.stringify(curves);
  if (curveCache.has(key)) return curveCache.get(key);
  const m = curveTable(curves.rgb), ch = ['r', 'g', 'b'].map((k) => curveTable(curves[k]));
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    for (let c = 0; c < 3; c++) {
      const x = m[i], j = Math.min(255, Math.round(x * 255));
      out[i * 4 + c] = Math.round(ch[c][j] * 255);
    }
    out[i * 4 + 3] = 255;
  }
  if (curveCache.size > 40) curveCache.clear();
  curveCache.set(key, out);
  return out;
}

/** Applique l'étalonnage g à l'image src (w × h) ; renvoie une toile, ou src si impossible */
export function applyGrade(src, w, h, g, seed = 0) {
  if (!init()) return src;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  gl.viewport(0, 0, w, h);
  gl.useProgram(prog);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texSrc);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  const f = (k) => (g[k] || 0) / 100;
  gl.uniform2f(U.px, 1 / w, 1 / h);
  gl.uniform1f(U.uExp, (g.exposure || 0) / 50); // ±2 diaphs
  gl.uniform1f(U.uHigh, f('highlights'));
  gl.uniform1f(U.uShad, f('shadows'));
  gl.uniform1f(U.uWhite, f('whites'));
  gl.uniform1f(U.uBlack, f('blacks'));
  gl.uniform1f(U.uTemp, f('temperature'));
  gl.uniform1f(U.uTint, f('tint'));
  gl.uniform1f(U.uVib, f('vibrance'));
  gl.uniform1f(U.uSharp, f('sharpen'));
  gl.uniform1f(U.uClar, f('clarity'));
  gl.uniform1f(U.uGrain, f('grain'));
  gl.uniform1f(U.uVig, f('vignette'));
  gl.uniform1f(U.uAber, f('aberration'));
  gl.uniform1f(U.uSeed, seed % 1000);
  const hsl = new Float32Array(24);
  (g.hsl || []).forEach((v, i) => { hsl[i * 3] = v[0] || 0; hsl[i * 3 + 1] = (v[1] || 0) / 100; hsl[i * 3 + 2] = (v[2] || 0) / 100; });
  gl.uniform1fv(U.uHsl, hsl);
  const wh = g.wheels || {};
  gl.uniform3fv(U.uLift, wheelRGB(wh.lift || { x: 0, y: 0, l: 0 }));
  gl.uniform3fv(U.uGamma, wheelRGB(wh.gamma || { x: 0, y: 0, l: 0 }));
  gl.uniform3fv(U.uGain, wheelRGB(wh.gain || { x: 0, y: 0, l: 0 }));
  const hasCurve = g.curves && Object.values(g.curves).some((c) => !identityCurve(c));
  gl.uniform1i(U.uHasCurve, hasCurve ? 1 : 0);
  if (hasCurve) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texCurve);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveBytes(g.curves));
  }
  const L = g.lut && M.project?.luts?.[g.lut];
  gl.uniform1i(U.uHasLut, L ? 1 : 0);
  if (L) {
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, texLut);
    if (lutKey !== g.lut) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, L.size, L.size, L.size, 0, gl.RGB, gl.UNSIGNED_BYTE, unb64(L.data));
      lutKey = g.lut;
    }
    gl.uniform1f(U.uLutSize, L.size);
    gl.uniform1f(U.uLutAmt, (g.lutAmount ?? 100) / 100);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return cv;
}
