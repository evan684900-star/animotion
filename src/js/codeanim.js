// « Animer avec du code » (pixel art) : éditeur, aperçu animé en direct, application au dessin
import { app, curLayer, refreshUI, store } from './state.js';
import { el, escapeHtml, makeCanvas, ctx2d } from './util.js';
import { modal, toast } from './dialogs.js';
import { structural } from './history.js';
import { requestRender, fitView } from './view.js';
import { commitFloating } from './tools.js';
import { Doc, unpackCel } from './doc.js';
import * as A from './actions.js';
import { icon } from './icons.js';
import { runCodeAnimation, API_DOC, API_NAMES } from './codeanim-engine.js';
import { EXAMPLES } from './codeanim-examples.js';

const palette = () => (Array.isArray(app.palette) ? app.palette : app.palette?.colors) || [];

/** Lance le code avec la taille du dessin actuel (ou 64×64 sans dessin) */
export function runCode(code) {
  const d = app.doc;
  return runCodeAnimation(code, { W: d && d.mode === 'pixel' ? d.width : 64, H: d && d.mode === 'pixel' ? d.height : 64, palette: palette() });
}

/**
 * Pose le résultat dans le dessin.
 * dest : 'layers' (nouveaux calques au-dessus), 'replace' (le calque actuel), 'project' (nouveau projet)
 * from : 'current' (à partir de la frame actuelle) ou 'first'
 */
export async function applyCodeResult(res, { dest = 'layers', from = 'current', setFps = true } = {}) {
  if (!res?.ok) return false;
  commitFloating();
  if (dest === 'project' || !app.doc || app.doc.mode !== 'pixel') {
    if (app.doc && app.dirty && !(await A.confirmLoseChanges())) return false;
    const d = Doc.create('pixel', res.W, res.H, res.fps || 12);
    d.layers[0].name = res.order[0] || 'Code';
    A.setDoc(d, { name: 'Animation en code' });
    from = 'first';
    dest = 'replace';
  }
  const d = app.doc, start = from === 'first' ? 0 : app.frameIndex;
  const tmp = makeCanvas(res.W, res.H), tctx = ctx2d(tmp);
  let made = 0;
  structural(() => {
    while (d.frames.length < start + res.n) d.frames.push(d.makeFrame());
    const base = app.layerIndex;
    const targets = res.order.map((name, i) => {
      if (dest === 'replace' && i === 0) return curLayer();
      const l = d.makeLayer(name);
      d.layers.splice(base + 1 + made, 0, l);
      made++;
      return l;
    });
    res.order.forEach((name, li) => {
      const L = targets[li];
      for (let k = 0; k < res.n; k++) {
        const F = d.frames[start + k], key = d.key(L.id, F.id);
        const p = res.frames[k][name];
        // l'image arrive déjà compressée : rangée telle quelle quand elle remplace tout (cas habituel)
        if (p && p.w === d.width && p.h === d.height && (dest === 'replace' || li > 0 || !d.cels.raw(key))) {
          d.cels.set(key, p);
          d.updateFlag(L.id, F.id);
          continue;
        }
        const c = ctx2d(d.getCel(L.id, F.id));
        if (dest === 'replace' && li === 0) c.clearRect(0, 0, d.width, d.height);
        if (!p) { d.updateFlag(L.id, F.id); continue; }
        tctx.clearRect(0, 0, res.W, res.H);
        tctx.drawImage(unpackCel(p), 0, 0);
        c.drawImage(tmp, 0, 0);
        d.updateFlag(L.id, F.id);
      }
    });
    if (setFps && res.fps) d.fps = res.fps;
  });
  if (made) app.layerIndex = Math.min(d.layers.length - 1, app.layerIndex);
  fitView();
  requestRender();
  refreshUI();
  return { frames: res.n, calques: res.order, debut: start };
}

// ---------------------------------------------------------------- coloration
const KW = new Set(['const', 'let', 'var', 'for', 'if', 'else', 'while', 'do', 'return', 'function', 'of', 'in', 'true', 'false', 'null', 'new', 'break', 'continue', 'switch', 'case', 'default', 'typeof']);
const API = new Set(API_NAMES);
const VARS = new Set(['f', 't', 'n', 'W', 'H', 'mem', 'palette', 'PI', 'TAU', 'sin', 'cos', 'tan', 'abs', 'floor', 'ceil', 'round', 'min', 'max', 'sqrt', 'pow', 'atan2']);
function highlight(code) {
  const re = /(\/\/[^\n]*)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-zÀ-ÿ_$][\wÀ-ÿ$]*)/g;
  let out = '', last = 0, m;
  while ((m = re.exec(code))) {
    out += escapeHtml(code.slice(last, m.index));
    const [tok, com, str, num, id] = m;
    const cls = com ? 'c' : str ? 's' : num ? 'n' : KW.has(id) ? 'k' : API.has(id) ? 'a' : VARS.has(id) ? 'v' : null;
    out += cls ? `<span class="ca-${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
    last = re.lastIndex;
  }
  return out + escapeHtml(code.slice(last)) + '\n';
}

// ---------------------------------------------------------------- l'atelier
export async function showCodeAnimator() {
  if (app.doc && app.doc.mode !== 'pixel') return toast('Animer avec du code est réservé au pixel art', 'warn');
  let code = store('codeAnim') || EXAMPLES[0][1];
  let res = null, timer = null, play = null, cur = 0, playing = true, runId = 0;

  const box = el('div', 'ca');
  // --- barre du haut
  const top = el('div', 'ca-top');
  const ex = el('select', 'ca-ex');
  ex.innerHTML = `<option value="">Exemples…</option>` + EXAMPLES.map(([n], i) => `<option value="${i}">${escapeHtml(n)}</option>`).join('');
  const runBtn = el('button', 'btn', icon('play', 14) + ' Tester <kbd>Ctrl+Entrée</kbd>');
  const docBtn = el('button', 'btn', icon('book', 14) + ' Aide');
  const status = el('span', 'ca-status muted', '');
  top.append(ex, runBtn, docBtn, status);
  // --- éditeur
  const ed = el('div', 'ca-editor');
  const gutter = el('div', 'ca-gutter');
  const hl = el('pre', 'ca-hl');
  const ta = el('textarea', 'ca-ta');
  ta.spellcheck = false;
  ta.value = code;
  ed.append(gutter, hl, ta);
  // --- aperçu
  const side = el('div', 'ca-side');
  const stage = el('div', 'ca-stage');
  const cv = el('canvas');
  stage.appendChild(cv);
  const ctl = el('div', 'ca-ctl');
  const pp = el('button', 'icon-btn', icon('pause', 16));
  pp.title = 'Lecture / pause';
  const fl = el('span', 'muted', '');
  ctl.append(pp, fl);
  const msg = el('div', 'ca-msg');
  const opts = el('div', 'ca-opts');
  opts.innerHTML = `
    <label>Mettre l’animation <select name="dest">
      <option value="layers">sur de nouveaux calques</option>
      <option value="replace">à la place du calque actuel</option>
      <option value="project">dans un nouveau projet</option></select></label>
    <label>À partir de <select name="from"><option value="current">la frame actuelle</option><option value="first">la première frame</option></select></label>
    <label class="rcheck"><input type="checkbox" name="fps" checked><span>Utiliser les images/seconde du code</span></label>`;
  const docPanel = el('div', 'ca-doc hidden');
  docPanel.innerHTML = API_DOC.map(([title, items]) => `<h4>${escapeHtml(title)}</h4>` + items.map(([sig, txt]) => `<div class="ca-api"><code>${escapeHtml(sig)}</code><span>${escapeHtml(txt)}</span></div>`).join('')).join('')
    + '<p class="muted">Le code est lancé une fois par frame. Les couleurs : <code>\'#ff004d\'</code>, <code>\'rouge\'</code>, un numéro de la palette, ou <code>\'transparent\'</code> pour effacer. Les mots anglais marchent aussi (rect, line, circle, text, fill, clear…).</p>';
  side.append(stage, ctl, msg, opts);
  const body = el('div', 'ca-body');
  body.append(ed, side, docPanel);
  box.append(top, body);

  // --- éditeur : coloration, numéros, tabulation
  const sync = () => {
    hl.innerHTML = highlight(ta.value);
    const lines = ta.value.split('\n').length;
    gutter.innerHTML = Array.from({ length: lines }, (_, i) => `<div data-l="${i + 1}">${i + 1}</div>`).join('');
    hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; gutter.scrollTop = ta.scrollTop;
  };
  ta.addEventListener('scroll', () => { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; gutter.scrollTop = ta.scrollTop; });
  // insertion qui garde l'historique d'annulation (Ctrl+Z) du champ
  const insert = (str) => {
    ta.focus();
    if (!document.execCommand?.('insertText', false, str)) { ta.setRangeText(str, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Tab') {
      e.preventDefault();
      insert('  ');
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      go();
    } else if (e.key === 'Enter') {
      // garde l'indentation de la ligne
      e.preventDefault();
      const s = ta.selectionStart, lineStart = ta.value.lastIndexOf('\n', s - 1) + 1, ind = /^\s*/.exec(ta.value.slice(lineStart, s))[0];
      const extra = /[{([]\s*$/.test(ta.value.slice(lineStart, s)) ? '  ' : '';
      insert('\n' + ind + extra);
    }
  });
  ta.addEventListener('input', () => {
    sync();
    store('codeAnim', ta.value);
    clearTimeout(timer);
    timer = setTimeout(go, 650);
  });
  ex.onchange = () => {
    if (ex.value === '') return;
    ta.value = EXAMPLES[+ex.value][1];
    ex.value = '';
    ta.dispatchEvent(new Event('input'));
    go();
  };
  docBtn.onclick = () => docPanel.classList.toggle('hidden');
  runBtn.onclick = () => go();
  pp.onclick = () => { playing = !playing; pp.innerHTML = icon(playing ? 'pause' : 'play', 16); };

  // --- exécution + aperçu
  function draw() {
    if (!res?.ok) return;
    const x = cv.getContext('2d');
    x.clearRect(0, 0, cv.width, cv.height);
    const t = makeCanvas(res.W, res.H), tc = t.getContext('2d');
    for (const name of res.order) {
      const p = res.frames[cur][name];
      if (!p) continue;
      x.drawImage(unpackCel(p), 0, 0);
    }
    fl.textContent = `Frame ${cur + 1} / ${res.n}`;
  }
  async function go() {
    clearTimeout(timer);
    const id = ++runId;
    status.textContent = 'Calcul…';
    const r = await runCode(ta.value);
    if (id !== runId) return; // une exécution plus récente est partie
    gutter.querySelectorAll('.err').forEach((n) => n.classList.remove('err'));
    if (r.error) {
      status.textContent = '';
      const line = r.error.line ? ` (ligne ${r.error.line})` : '';
      msg.innerHTML = `<div class="ca-err">${icon('warning', 14)} ${escapeHtml(r.error.message)}${line}</div>` + (r.logs?.length ? `<pre class="ca-log">${escapeHtml(r.logs.join('\n'))}</pre>` : '');
      if (r.error.line) gutter.querySelector(`[data-l="${r.error.line}"]`)?.classList.add('err');
      return;
    }
    res = r;
    cur = 0;
    cv.width = r.W; cv.height = r.H;
    const k = Math.max(1, Math.floor(Math.min(300 / r.W, 300 / r.H)));
    cv.style.width = r.W * k + 'px'; cv.style.height = r.H * k + 'px';
    status.textContent = '';
    msg.innerHTML = `<div class="ca-ok">${icon('check', 14)} ${r.n} frame${r.n > 1 ? 's' : ''} · ${r.W}×${r.H} · ${r.fps || app.doc?.fps || 12} i/s · calque${r.order.length > 1 ? 's' : ''} : ${escapeHtml(r.order.join(', ') || '(rien dessiné)')}</div>`
      + (r.logs?.length ? `<pre class="ca-log">${escapeHtml(r.logs.join('\n'))}</pre>` : '');
    clearInterval(play);
    draw();
    play = setInterval(() => { if (playing && res) { cur = (cur + 1) % res.n; draw(); } }, 1000 / (r.fps || app.doc?.fps || 12));
  }

  sync();
  setTimeout(go, 50);
  const choice = await modal({
    title: 'Animer avec du code',
    content: box,
    wide: true,
    onOpen: (m) => { m.classList?.add('ca-modal'); m.closest?.('.modal')?.classList.add('ca-modal'); setTimeout(() => ta.focus(), 50); },
    buttons: [{ label: 'Fermer', value: null }, { label: 'Créer l’animation', value: 'apply', primary: true }],
  });
  clearInterval(play);
  clearTimeout(timer);
  if (choice !== 'apply') return;
  res = await runCode(ta.value); // toujours le code tel qu'il est maintenant
  if (!res?.ok) return toast('Le code a une erreur : corrige-la avant de créer l’animation', 'error', 6000);
  const o = { dest: opts.querySelector('[name=dest]').value, from: opts.querySelector('[name=from]').value, setFps: opts.querySelector('[name=fps]').checked };
  const r = await applyCodeResult(res, o);
  if (r) toast(`Animation créée : ${r.frames} frames, ${r.calques.length} calque${r.calques.length > 1 ? 's' : ''} (Ctrl+Z pour annuler)`, 'ok', 5000);
}
