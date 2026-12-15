// Aide › Journal : le carnet de santé de l'appli, lisible, avec un rapport à copier pour signaler un problème
import { el, escapeHtml } from './util.js';
import { modal, toast } from './dialogs.js';
import { isTauri } from './platform.js';
import { store } from './state.js';
import { currentVersion } from './update.js';
import { lang } from './i18n.js';

const T = window.__TAURI__;
const dev = () => !!store('devMode');

/** heure lisible : « 14:32:05 » aujourd'hui, sinon « 12/12 14:32 » */
function when(t) {
  if (!t) return '';
  const d = new Date(t * 1000), today = new Date().toDateString() === d.toDateString();
  const loc = lang === 'en' ? 'en-GB' : 'fr-FR';
  return today ? d.toLocaleTimeString(loc) : d.toLocaleString(loc, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
// hors mode développeur, les traces de Claude restent cachées (comme ses options)
const visible = (e) => dev() || (e.type !== 'claude' && !/claude/i.test(e.quoi || ''));

async function load() {
  if (!isTauri) return null;
  try {
    return await T.core.invoke('health_report');
  } catch {
    return null;
  }
}

/** Rapport en texte, à coller dans un message */
async function textReport(r) {
  const L = [];
  L.push(`Rapport Animotion — ${new Date().toLocaleString('fr-FR')}`);
  L.push(`Version ${await currentVersion()} · ouverte ${r?.ouverte_depuis || '?'} · langue ${lang}`);
  L.push(`Système : ${navigator.userAgent}`);
  if (performance.memory) L.push(`Mémoire JS : ${Math.round(performance.memory.usedJSHeapSize / 1048576)} Mo`);
  L.push('');
  const crashes = r?.plantages_et_blocages || [];
  L.push(`== Plantages et blocages (${crashes.length})`);
  for (const c of crashes) {
    L.push(`- ${when(c.t)} · ${c.type} : ${c.raison}${c.code_de_sortie != null ? ` (code ${c.code_de_sortie})` : ''}${c.version ? ` · v${c.version}` : ''}`);
    if (dev() && c.action_de_claude_en_cours) L.push(`    pendant l'action de Claude : ${c.action_de_claude_en_cours}`);
    for (const a of (c.avant || []).filter(visible)) L.push(`    ${when(a.t)} ${a.quoi}`);
  }
  const errs = (r?.erreurs_recentes || []).filter(visible);
  L.push('', `== Erreurs récentes (${errs.length})`);
  for (const e of errs) L.push(`- ${when(e.t)} ${e.quoi}`);
  const act = (r?.activite_recente || []).filter(visible);
  L.push('', `== Activité récente (${act.length})`);
  for (const a of act) L.push(`- ${when(a.t)} ${a.quoi}`);
  return L.join('\n');
}

function section(title, items, empty, render) {
  const s = el('div', 'jr-sec');
  s.appendChild(el('h3', null, `${escapeHtml(title)} <span>${items.length}</span>`));
  if (!items.length) s.appendChild(el('p', 'jr-empty', escapeHtml(empty)));
  for (const it of items) s.appendChild(render(it));
  return s;
}

export async function showJournal() {
  const box = el('div', 'journal');
  let r = await load();
  const render = () => {
    box.innerHTML = '';
    if (!isTauri) {
      box.appendChild(el('p', 'jr-empty', 'Le journal est disponible dans l’appli Windows.'));
      return;
    }
    if (!r) {
      box.appendChild(el('p', 'jr-empty', 'Impossible de lire le journal.'));
      return;
    }
    const crashes = r.plantages_et_blocages || [];
    box.appendChild(section('Plantages et blocages', crashes, 'Aucun plantage enregistré 🎉', (c) => {
      const d = el('div', 'jr-crash');
      d.innerHTML = `<div class="jr-head"><b>${escapeHtml(c.type || '')}</b><span>${escapeHtml(when(c.t))}${c.quand ? ` · ${escapeHtml(c.quand)}` : ''}</span></div>
        <div class="jr-why">${escapeHtml(c.raison || '')}</div>`;
      const before = (c.avant || []).filter(visible);
      if (before.length) {
        const ul = el('ul', 'jr-before');
        ul.innerHTML = before.map((a) => `<li><time>${escapeHtml(when(a.t))}</time>${escapeHtml(a.quoi)}</li>`).join('');
        d.append(el('div', 'jr-label', 'Juste avant :'), ul);
      }
      return d;
    }));
    const line = (a) => el('div', 'jr-line' + (a.type === 'erreur' ? ' err' : ''), `<time>${escapeHtml(when(a.t))}</time><span>${escapeHtml(a.quoi)}</span>`);
    box.appendChild(section('Erreurs récentes', (r.erreurs_recentes || []).filter(visible), 'Aucune erreur', line));
    box.appendChild(section('Activité récente', (r.activite_recente || []).filter(visible), 'Rien pour l’instant', line));
    box.appendChild(el('p', 'jr-folder', `Dossier du journal : <code class="no-i18n">${escapeHtml(r.dossier || '')}</code>`));
  };
  render();
  await modal({
    title: 'Journal',
    content: box,
    wide: true,
    buttons: [
      { label: 'Vider', value: 'clear', danger: true },
      { label: 'Copier le rapport', value: 'copy' },
      { label: 'Fermer', value: null, primary: true },
    ],
    onOpen: (m, close) => {
      // les boutons Copier et Vider ne ferment pas la fenêtre
      for (const b of m.querySelectorAll('.modal-foot button')) {
        const label = b.textContent.trim();
        if (/Copier|Copy/.test(label)) b.onclick = async (e) => {
          e.stopPropagation();
          const text = await textReport(r);
          try {
            await navigator.clipboard.writeText(text);
            toast('Rapport copié : colle-le dans ton message', 'ok');
          } catch {
            toast('Copie impossible : sélectionne le texte et fais Ctrl+C', 'warn');
          }
        };
        if (/Vider|Clear/.test(label)) b.onclick = async (e) => {
          e.stopPropagation();
          if (!isTauri) return;
          await T.core.invoke('health_clear').catch(() => {});
          r = await load();
          render();
          toast('Journal vidé', 'ok');
        };
      }
    },
  });
}
