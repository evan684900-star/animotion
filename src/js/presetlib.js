// Bibliothèque de presets en grand : grille de vignettes, recherche, filtres
import { el, escapeHtml } from './util.js';
import { modal } from './dialogs.js';
import { icon } from './icons.js';
import { showMenu } from './ctxmenu.js';
import * as P from './presets.js';

// rôle : fond (en dessous) ou élément (au-dessus) ; une scène (mini-projet) a aussi un rôle
const typeOf = (p) => (p.kind === 'fond' ? 'fond' : 'element');
const TYPE_LABEL = { fond: 'Fond', element: 'Élément' };
const match = (p, f) => f === 'all' || (f === 'scene' ? !!p.scene : typeOf(p) === f);

export function presetTip(p) {
  return `${p.name}${p.scene ? ' (' + P.presetInfo(p) + ')' : ''} — clic : ${p.scene ? 'ajouter ses calques au projet' : p.kind === 'fond' ? 'ajouter le fond sur un calque en bas' : 'ajouter sur un nouveau calque'} · clic droit : plus d’options`;
}

export async function showPresetLibrary() {
  let filter = 'all', query = '';
  const box = el('div', 'plib');
  const bar = el('div', 'plib-bar');
  const search = el('input', 'plib-search');
  Object.assign(search, { type: 'search', placeholder: 'Rechercher un preset…' });
  const chips = el('div', 'plib-chips');
  const grid = el('div', 'plib-grid');
  bar.append(search, chips);
  box.append(bar, grid);
  let close = null;

  function render() {
    const all = P.getPresets();
    const count = { all: all.length, scene: 0, fond: 0, element: 0 };
    all.forEach((p) => { count[typeOf(p)]++; if (p.scene) count.scene++; });
    chips.innerHTML = '';
    for (const [id, label] of [['all', 'Tous'], ['fond', 'Fonds'], ['element', 'Éléments'], ['scene', 'Scènes']]) {
      const c = el('button', 'plib-chip' + (filter === id ? ' on' : ''), `${label} <b>${count[id]}</b>`);
      c.onclick = () => { filter = id; render(); };
      chips.appendChild(c);
    }
    const q = query.trim().toLowerCase();
    const list = all.filter((p) => match(p, filter) && (!q || p.name.toLowerCase().includes(q)));
    grid.innerHTML = '';
    if (!all.length) grid.appendChild(el('p', 'muted plib-empty', 'Aucun preset pour l’instant. Sélectionne un personnage ou un décor, puis clic droit › Enregistrer dans les presets.'));
    else if (!list.length) grid.appendChild(el('p', 'muted plib-empty', 'Aucun preset ne correspond.'));
    for (const p of list) {
      const t = typeOf(p);
      const card = el('button', 'plib-card t-' + t + (p.scene ? ' is-scene' : ''));
      card.innerHTML = `<span class="plib-th"><img src="${p.thumb}" alt=""></span>
        <span class="plib-name">${escapeHtml(p.name)}</span>
        <span class="plib-info"><i class="plib-tag">${TYPE_LABEL[t]}</i>${p.scene ? '<i class="plib-tag sc">Scène</i>' : ''}${escapeHtml(P.presetInfo(p) || `${p.w}×${p.h}`)}</span>`;
      card.title = presetTip(p);
      card.onclick = () => { close?.(); P.insertPreset(p, 'layer'); };
      card.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, P.presetMenuItems(p).map((it) => (it === '-' || !/^(Ajouter|Coller|Fusionner)/.test(it.label) ? it : { ...it, act: () => { close?.(); it.act(); } })), p.name); };
      grid.appendChild(card);
    }
  }
  search.oninput = () => { query = search.value; render(); };
  search.onkeydown = (e) => e.stopPropagation();
  P.presetListeners.add(render);
  render();
  await modal({
    title: 'Bibliothèque de presets',
    content: box,
    wide: true,
    onOpen: (m, c) => { m.classList.add('plib-modal'); close = () => c(null); setTimeout(() => search.focus(), 50); },
    buttons: [{ label: 'Fermer', value: null }],
  });
  P.presetListeners.delete(render);
}

/** Bande compacte pour le ruban : les presets récents + « Tout voir » */
let strip = null;
export function presetStrip() {
  // le ruban se reconstruit à chaque action : on réutilise la même bande tant que la liste n'a pas changé
  // (sinon toutes les vignettes sont recréées et redécodées à chaque coup de crayon)
  const max = Math.max(3, Math.min(10, Math.floor((window.innerWidth - 760) / 52)));
  const key = P.presetsVersion() + ':' + max + ':' + document.documentElement.lang;
  if (strip?.key === key) return strip.node;
  const node = buildStrip(max);
  strip = { key, node };
  return node;
}
function buildStrip(max) {
  const wrap = el('div', 'preset-strip');
  const list = P.getPresets();
  if (!list.length) {
    wrap.appendChild(el('span', 'muted preset-empty', 'Clic droit sur le dessin › Enregistrer dans les presets : tes fonds, persos et scènes apparaîtront ici.'));
    return wrap;
  }
  for (const p of list.slice(0, max)) {
    const t = typeOf(p);
    const b = el('button', 'preset-tile t-' + t + (p.scene ? ' is-scene' : ''));
    b.innerHTML = `<img src="${p.thumb}" alt=""><i></i>`;
    b.title = presetTip(p);
    b.onclick = () => P.insertPreset(p, 'layer');
    b.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, P.presetMenuItems(p), p.name); };
    wrap.appendChild(b);
  }
  const all = el('button', 'preset-all', `${icon('sheet', 16)}<span>Tout voir</span><b>${list.length}</b>`);
  all.title = 'Ouvrir la bibliothèque : toutes les vignettes en grand, recherche et filtres';
  all.onclick = showPresetLibrary;
  wrap.appendChild(all);
  return wrap;
}
