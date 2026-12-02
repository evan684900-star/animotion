// Menu clic droit réutilisable : icônes, raccourcis, séparateurs et sous-menus
import { el, escapeHtml } from './util.js';
import { icon } from './icons.js';

let root = null;

export function closeMenu() {
  root?.remove();
  root = null;
  document.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', closeMenu);
  window.removeEventListener('resize', closeMenu);
}
function outside(e) {
  if (root && !root.contains(e.target)) closeMenu();
}
function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeMenu();
  }
}

/**
 * Ouvre un menu à la position (x, y).
 * items : [{ label, icon, kbd, act, disabled, danger, items: [...] } | '-']
 */
export function showMenu(x, y, items, title = '') {
  closeMenu();
  root = el('div', 'ctx-root');
  document.body.appendChild(root);
  const m = buildMenu(items, title);
  root.appendChild(m);
  place(m, x, y);
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', onKey, true); // avant les fenêtres : Échap ferme seulement le menu
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
  });
  return m;
}

function buildMenu(items, title) {
  const m = el('div', 'ctx-menu');
  m.setAttribute('role', 'menu');
  if (title) m.appendChild(el('div', 'ctx-title', escapeHtml(title)));
  for (const it of items) {
    if (!it) continue;
    if (it === '-') {
      if (m.lastChild && !m.lastChild.classList.contains('ctx-sep')) m.appendChild(el('div', 'ctx-sep'));
      continue;
    }
    const b = el('button', 'ctx-item' + (it.danger ? ' danger' : '') + (it.items ? ' sub' : ''));
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    b.innerHTML = `<span class="ctx-ic">${it.icon ? icon(it.icon, 15) : it.img ? `<img src="${it.img}" alt="">` : ''}</span><span class="ctx-label">${escapeHtml(it.label)}</span>` +
      (it.kbd ? `<kbd>${escapeHtml(it.kbd)}</kbd>` : '') + (it.items ? `<span class="ctx-arrow">${icon('chevR', 13)}</span>` : '');
    if (it.items) {
      let child = null;
      const open = () => {
        if (child) return;
        for (const o of m.querySelectorAll(':scope > .ctx-item.open')) o.dispatchEvent(new Event('closesub'));
        child = buildMenu(it.items.length ? it.items : [{ label: it.empty || 'Rien ici', disabled: true }]);
        root.appendChild(child);
        b.classList.add('open');
        const r = b.getBoundingClientRect();
        place(child, r.right - 4, r.top - 5, r.left + 4);
      };
      b.addEventListener('closesub', () => { child?.remove(); child = null; b.classList.remove('open'); });
      b.onpointerenter = open;
      b.onclick = open;
      // quitter un autre élément ferme le sous-menu ouvert
    } else {
      b.onpointerenter = () => { for (const o of m.querySelectorAll(':scope > .ctx-item.open')) o.dispatchEvent(new Event('closesub')); };
      b.onclick = () => {
        closeMenu();
        it.act?.();
      };
    }
    m.appendChild(b);
  }
  if (m.lastChild?.classList.contains('ctx-sep')) m.lastChild.remove();
  return m;
}

/** Garde le menu dans la fenêtre (à gauche du point s'il n'y a pas la place à droite) */
function place(m, x, y, leftEdge = null) {
  m.style.left = '0px';
  m.style.top = '0px';
  const r = m.getBoundingClientRect(), W = innerWidth, H = innerHeight;
  let X = x, Y = y;
  if (X + r.width > W - 6) X = leftEdge != null ? leftEdge - r.width : W - r.width - 6;
  if (Y + r.height > H - 6) Y = Math.max(6, H - r.height - 6);
  m.style.left = Math.max(6, X) + 'px';
  m.style.top = Math.max(6, Y) + 'px';
}
