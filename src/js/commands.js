// Commandes rapides (Ctrl+K) : taper quelques lettres pour trouver et lancer n'importe quelle action
import { app, store } from './state.js';
import { el, escapeHtml } from './util.js';
import { icon } from './icons.js';
import { tr } from './i18n.js';
import { isModalOpen } from './dialogs.js';
import { allCommands } from './ribbon.js';

const plain = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Note d'une commande pour une recherche (0 = ne correspond pas) : chaque mot tapé doit se retrouver quelque part */
export function score(query, label, extra = '') {
  const words = plain(query).split(/\s+/).filter(Boolean), l = plain(label), x = plain(extra);
  let s = 1;
  for (const w of words) {
    const i = l.indexOf(w);
    if (i === 0) s += 8;
    else if (i > 0) s += /[^a-z0-9]/.test(l[i - 1]) ? 5 : 2;
    else if (x.includes(w)) s += 1;
    else return 0;
  }
  return s - l.length / 200;
}

let open = null;
export function closeCommands() {
  open?.remove();
  open = null;
}
/** list : actions à proposer (par défaut celles du ruban) ; le montage donne les siennes */
export function showCommands(actions = null) {
  if (!Array.isArray(actions)) actions = null;
  if (open) return closeCommands();
  if ((!app.doc && !actions) || isModalOpen()) return;
  const recent = store('cmdRecent') || [];
  // le texte cherché est celui qu'on voit : français ou anglais
  const list = (actions || allCommands()).map((c) => ({ ...c, id: [c.tab, c.where, c.icon, c.tip, actions ? c.label : ''].join('/'), name: tr(c.label), place: `${tr(c.tab)} › ${tr(c.where)}`, tipText: tr(c.tip || '') }));
  open = el('div', 'cmd-overlay no-i18n');
  const box = el('div', 'cmd-box'), input = el('input', 'cmd-input'), out = el('div', 'cmd-list');
  input.placeholder = tr(actions ? 'Tape une action : couper, silence, vitesse…' : 'Tape une action : miroir, exporter, grille…');
  input.spellcheck = false;
  box.append(input, out);
  open.appendChild(box);
  document.body.appendChild(open);
  let hits = [], cur = 0;
  const run = (c) => {
    if (!c) return;
    closeCommands();
    store('cmdRecent', [c.id, ...recent.filter((x) => x !== c.id)].slice(0, 6));
    c.act();
  };
  const mark = () => [...out.children].forEach((n, i) => { n.classList.toggle('on', i === cur); if (i === cur) n.scrollIntoView({ block: 'nearest' }); });
  const draw = () => {
    const q = input.value.trim();
    const rank = (c) => { const i = recent.indexOf(c.id); return i < 0 ? 0 : 10 - i; };
    hits = (q ? list.map((c) => [score(q, c.name, c.place + ' ' + c.tipText), c]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).map((x) => x[1]) : [...list].sort((a, b) => rank(b) - rank(a))).slice(0, 40);
    cur = 0;
    out.innerHTML = hits.length ? '' : `<p class="muted">${escapeHtml(tr('Aucune action trouvée'))}</p>`;
    hits.forEach((c, i) => {
      const b = el('button', 'cmd-item', `${icon(c.icon, 17)}<span>${escapeHtml(c.name)}</span><small>${escapeHtml(c.place)}</small>`);
      if (c.tipText) b.title = c.tipText;
      b.onpointermove = () => { if (cur !== i) { cur = i; mark(); } };
      b.onclick = () => run(c);
      out.appendChild(b);
    });
    if (hits.length) mark();
  };
  input.oninput = draw;
  open.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); closeCommands(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (hits.length) { cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; mark(); } }
    else if (e.key === 'Enter') { e.preventDefault(); run(hits[cur]); }
  });
  open.addEventListener('pointerdown', (e) => { if (e.target === open) closeCommands(); });
  draw();
  input.focus();
}
