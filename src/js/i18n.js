// Langue de l'interface (français / anglais).
// L'appli est écrite en français. En anglais, une couche de traduction surveille ce qui s'affiche (textes, info-bulles,
// textes d'aide des champs) et le remplace d'après un dictionnaire : pas besoin de toucher aux milliers de textes du code.
// Le texte d'origine est gardé : on repasse en français sans redémarrer.
import { EN, EN_PATTERNS } from './i18n-en.js';

const KEY = 'animotion.lang';
function detect() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    if (v === 'fr' || v === 'en') return v;
  } catch {}
  return /^fr\b/i.test(navigator.language || 'fr') ? 'fr' : 'en';
}
export let lang = detect();

// motifs « Frame {0} / {1} » → expressions régulières (les plus longs d'abord : plus précis)
const PATTERNS = EN_PATTERNS.map(([fr, en]) => {
  const parts = fr.split(/(\{\d+\})/);
  // une valeur peut être vide (« calque{6} » au singulier)
  const re = new RegExp('^' + parts.map((p) => (/^\{\d+\}$/.test(p) ? '(.*?)' : p.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))).join('') + '$', 's');
  const order = parts.filter((p) => /^\{\d+\}$/.test(p)).map((p) => +p.slice(1, -1));
  return { re, en, order, len: fr.length };
}).sort((a, b) => b.len - a.len);

/** Traduit un texte (renvoie le texte tel quel s'il n'est pas connu ou si l'interface est en français) */
export function tr(s) {
  if (lang === 'fr' || !s) return s;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  const core = m[2].replace(/\s+/g, ' ');
  if (!core || !/[A-Za-zÀ-ÿ]/.test(core)) return s;
  const t = trCore(core, 0);
  return t === undefined ? s : m[1] + t + m[3];
}
function trCore(core, depth) {
  if (depth > 4 || !/[A-Za-zÀ-ÿ]/.test(core)) return undefined;
  let t = EN[core];
  if (t !== undefined) return t;
  for (const p of PATTERNS) {
    const r = p.re.exec(core);
    if (!r) continue;
    const vals = [];
    p.order.forEach((n, i) => (vals[n] = r[i + 1]));
    // une valeur peut elle-même être un texte à traduire (« la frame 1 du calque « Calque 1 » »)
    return p.en.replace(/\{(\d+)\}/g, (_, n) => (vals[+n] !== undefined ? trCore(vals[+n], depth + 1) ?? vals[+n] : ''));
  }
  // textes composés par le code : « Nouveau (Ctrl+N) », « Opacité — Calque 1 », « Découvrir ← »…
  let r = /^(.+?) \((.+)\)$/s.exec(core);
  if (r && !/[()]/.test(r[1])) {
    const a = trCore(r[1], depth + 1), b = trCore(r[2], depth + 1) ?? trCore(`(${r[2]})`, depth + 1)?.replace(/^\((.*)\)$/s, '$1');
    if (a !== undefined || b !== undefined) return `${a ?? r[1]} (${b ?? r[2]})`;
  }
  for (const sep of [' — ', ' · ', ' – ']) {
    const i = topLevel(core, sep);
    if (i > 0) return joined([core.slice(0, i), core.slice(i + sep.length)], sep, depth);
  }
  r = /^(.+?)\s*([←→↑↓↖↗↘↙↻↺↔↕⟷╱╲]+|\(?[A-Z][\w+-]*\+[\w+-]+\)?|…)$/su.exec(core);
  if (r && r[1] !== core) {
    const a = trCore(r[1], depth + 1);
    if (a !== undefined) return core.replace(r[1], a);
  }
  return undefined;
}
/** Position d'un séparateur hors des parenthèses (-1 si aucun) */
function topLevel(s, sep) {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') d++;
    else if (s[i] === ')') d = Math.max(0, d - 1);
    else if (!d && s.startsWith(sep, i)) return i;
  }
  return -1;
}
function joined(parts, sep, depth) {
  const out = parts.map((p) => trCore(p, depth + 1));
  if (out.every((x) => x === undefined)) return undefined;
  return out.map((x, i) => x ?? parts[i]).join(sep);
}

// ---------------------------------------------------------- traduction de la page
const ATTRS = ['title', 'placeholder', 'aria-label', 'data-tip'];
const SKIP = 'textarea, input, [contenteditable], pre, code, script, style, .no-i18n';
const origText = new WeakMap(); // nœud texte → texte français d'origine
const origAttr = new WeakMap(); // élément → { attribut: texte français }
// ce que la traduction vient d'écrire : on ne le retraduit jamais (sinon un texte traduit pourrait
// correspondre à un autre motif et grossir sans fin)
const wrote = new WeakMap(); // nœud texte → texte écrit par la traduction
const wroteAttr = new WeakMap(); // élément → { attribut: texte écrit }

function skipped(node) {
  const e = node.nodeType === 1 ? node : node.parentElement;
  return !e || !!e.closest(SKIP);
}
// les info-bulles et textes d'aide des champs se traduisent (pas ce qu'on tape dedans)
const attrSkipped = (e) => !!e.closest('[contenteditable], .no-i18n');
// même mot français, sens différent selon l'endroit : bouton « Annuler » du ruban = Undo (ailleurs : Cancel)
const CONTEXT = { undo: { Annuler: 'Undo' } };
function inContext(n, s) {
  const e = n.nodeType === 1 ? n : n.parentElement;
  const ctx = e?.closest('[data-icon]')?.dataset.icon;
  const m = ctx && CONTEXT[ctx];
  if (!m) return undefined;
  const core = s.trim();
  if (m[core]) return s.replace(core, m[core]);
  const k = Object.keys(m).find((k) => core.startsWith(k + ' ('));
  return k ? s.replace(k, m[k]).replace(/\((.+)\)$/, (_, x) => `(${tr(x)})`) : undefined;
}
function doText(n) {
  const cur = n.nodeValue;
  if (wrote.get(n) === cur || skipped(n)) return;
  const t = (lang === 'en' && inContext(n, cur)) || tr(cur);
  if (t !== cur) {
    origText.set(n, cur);
    wrote.set(n, t);
    n.nodeValue = t;
  }
}
function doAttrs(e) {
  if (attrSkipped(e)) return;
  for (const a of ATTRS) {
    const v = e.getAttribute(a);
    if (!v) continue;
    const w = wroteAttr.get(e);
    if (w && w[a] === v) continue;
    const t = (lang === 'en' && inContext(e, v)) || tr(v);
    if (t !== v) {
      const o = origAttr.get(e) || {};
      o[a] = v;
      origAttr.set(e, o);
      wroteAttr.set(e, { ...w, [a]: t });
      e.setAttribute(a, t);
    }
  }
}
function doTree(root) {
  if (root.nodeType === 3) return doText(root);
  if (root.nodeType !== 1) return;
  doAttrs(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) (n.nodeType === 3 ? doText(n) : doAttrs(n));
}

let observer = null;
function watch() {
  if (observer) return;
  observer = new MutationObserver((list) => {
    if (lang === 'fr') return;
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(doTree);
      else if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') doAttrs(m.target);
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

/** Remet le texte français d'origine partout */
function restore(root) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.nodeType === 3) {
      const o = origText.get(n);
      if (o !== undefined) { n.nodeValue = o; origText.delete(n); wrote.delete(n); }
    } else {
      const o = origAttr.get(n);
      if (o) { for (const [a, v] of Object.entries(o)) n.setAttribute(a, v); origAttr.delete(n); wroteAttr.delete(n); }
    }
  }
}

const listeners = new Set();
export const onLangChange = (fn) => listeners.add(fn);

export function setLang(l) {
  if (l !== 'fr' && l !== 'en') return;
  lang = l;
  try { localStorage.setItem(KEY, JSON.stringify(l)); } catch {}
  document.documentElement.lang = l;
  if (l === 'en') doTree(document.body);
  else restore(document.body);
  listeners.forEach((fn) => fn(l));
}

export function initI18n() {
  document.documentElement.lang = lang;
  watch();
  if (lang === 'en') doTree(document.body);
}
