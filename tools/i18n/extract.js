// Extrait les textes visibles (français) du code d'Animotion
const fs = require('fs'), path = require('path'), acorn = require('acorn'), walk = require('acorn-walk');
const ROOT = path.join(__dirname, '../../src/js');
const SKIP = new Set(['mcp.js', 'mcp-montage.js', 'claude-prompt.js', 'codeanim-examples.js', 'icons.js', 'i18n.js', 'i18n-en.js']);
const files = [...fs.readdirSync(ROOT).map((f) => path.join(ROOT, f)), ...fs.readdirSync(ROOT + '/montage').map((f) => path.join(ROOT, 'montage', f))].filter((f) => f.endsWith('.js') && !SKIP.has(path.basename(f)) && !f.includes('/vendor/'));
const out = new Map();
const FR = /[a-zA-ZÀ-ÿ]/;
const looksCode = (s) => /=>|\bfunction\b|^[#.]?[a-z][\w-]*(\s*[>+~]\s*|\s+)[.#\[a-z][\w-]*$|rgba?\(|hsla?\(|translate\(|^\d|var\(--|^[a-z-]+:\s|^\s*$|^[a-z]+\/[a-z0-9.+-]+$|\.(png|js|css|mjs|json|animo)$|^https?:|^[\w-]+\.[\w-]+$|^(top|left|right|bottom|center|middle|auto|none|block|flex|grid|hidden|visible)$/.test(s);
function wanted(s) {
  s = s.trim();
  if (s.length < 2 || !FR.test(s) || looksCode(s)) return false;
  if (/^[a-z][a-zA-Z0-9_]*$/.test(s)) return false; // identifiant
  if (/^[a-z0-9_-]+$/.test(s) && !/[àâçéèêëîïôûùüÿœ]/.test(s)) return false; // clé, classe
  if (/^[A-Z_][A-Z0-9_]+$/.test(s)) return false; // constante
  if (/^[\w-]+(\s[\w-]+)*$/.test(s) && /^[a-z]/.test(s) && !/\s/.test(s)) return false;
  if (/^(mt|ca|ch|plib|ctx|tl|rbtn|preset|brush|pal|start|modal|tab|btn|chip|link|cfg|recover)[-\w]*(\s[\w-]+)*$/.test(s)) return false; // classes CSS
  return true;
}
function add(s, file, kind) {
  s = s.replace(/\s+/g, ' ').trim();
  if (!wanted(s.replace(/\{\d+\}/g, ''))) return;
  const e = out.get(s) || { s, kind, files: new Set() };
  e.files.add(path.basename(file));
  out.set(s, e);
}
function addMaybeHtml(s, file, kind) {
  // attributs visibles écrits dans le HTML : title="…", placeholder="…", aria-label="…"
  for (const m of s.matchAll(/\b(?:title|placeholder|aria-label)="([^"]+)"/g)) add(m[1], file, kind);
  if (/<[a-z][^>]*>|<\/[a-z]+>/i.test(s)) {
    for (const seg of s.split(/<[^>]+>/)) add(seg.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), file, kind);
  } else add(s, file, kind);
}
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module' }); } catch (e) { console.error('PARSE', f, e.message); continue; }
  walk.full(ast, (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') addMaybeHtml(n.value, f, 'exact');
    else if (n.type === 'TemplateLiteral') {
      let s = '';
      n.quasis.forEach((q, i) => { s += q.value.cooked ?? q.value.raw; if (i < n.expressions.length) s += `{${i}}`; });
      addMaybeHtml(s, f, n.expressions.length ? 'pattern' : 'exact');
    }
  });
}
const list = [...out.values()].map((e) => ({ s: e.s, kind: /\{\d+\}/.test(e.s) ? 'pattern' : 'exact', files: [...e.files].join(',') }));
fs.writeFileSync(path.join(__dirname, 'strings.json'), JSON.stringify(list, null, 1));
const by = {}; for (const e of list) for (const f of e.files.split(',')) by[f] = (by[f] || 0) + 1;
console.log('total', list.length, 'exacts', list.filter((e) => e.kind === 'exact').length, 'motifs', list.filter((e) => e.kind === 'pattern').length, 'caractères', list.reduce((n, e) => n + e.s.length, 0));
console.log(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([f, n]) => f + ':' + n).join('  '));
