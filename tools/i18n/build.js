const fs = require('fs');
// dictionnaire : dict.json (traductions des textes du code) + extra.tsv (ajouts à la main : « fr<TAB>en »)
const tr = new Map(Object.entries(require(require('path').join(__dirname, 'dict.json'))));
for (const ln of fs.readFileSync(require('path').join(__dirname, 'extra.tsv'), 'utf8').split('\n')) {
  if (!ln.trim()) continue;
  const [fr, en] = ln.split('\t');
  tr.set(fr.trim(), en.trim());
}
const exact = {}, patterns = [];
for (const [fr, en] of tr) {
  if (fr === en) continue;
  if (/\{\d+\}/.test(fr)) patterns.push([fr, en]); else exact[fr] = en;
}
// « {0} Retour » : {0} est souvent une icône (un élément à part dans la page) → on ajoute aussi les versions sans elle
// (sans celle du début, sans celle de la fin, sans les deux)
const variant = (fr, en, lead, tail) => {
  let f = fr, e = en;
  if (lead) { const m = /^\{(\d+)\}\s/.exec(f); if (!m || !e.startsWith(m[0])) return null; f = f.slice(m[0].length); e = e.slice(m[0].length); }
  if (tail) { const m = /\s\{(\d+)\}$/.exec(f); if (!m || !e.endsWith(m[0])) return null; f = f.slice(0, -m[0].length); e = e.slice(0, -m[0].length); }
  return [f, e];
};
for (const [fr, en] of [...patterns]) {
  for (const [lead, tail] of [[1, 0], [0, 1], [1, 1]]) {
    const v = variant(fr, en, lead, tail);
    if (!v || v[0] === fr || !v[0].trim()) continue;
    if (/\{\d+\}/.test(v[0])) { if (!patterns.some((p) => p[0] === v[0])) patterns.push(v); }
    else if (!(v[0] in exact)) exact[v[0]] = v[1];
  }
}
const out = `// Dictionnaire français → anglais de l'interface (généré à partir des textes du code, puis traduit).
// Textes exacts, puis motifs : {0}, {1}… = valeurs qui changent (nombres, noms…).
export const EN = ${JSON.stringify(exact, null, 1)};
export const EN_PATTERNS = ${JSON.stringify(patterns, null, 1)};
`;
fs.writeFileSync(require('path').join(__dirname, '../../src/js/i18n-en.js'), out);
console.log('exacts', Object.keys(exact).length, 'motifs', patterns.length, 'taille', out.length);
