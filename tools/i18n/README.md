# Traduction anglaise de l'interface

L'appli est écrite en français. `src/js/i18n.js` traduit ce qui s'affiche grâce au dictionnaire
`src/js/i18n-en.js`, qui est **généré** : ne pas le modifier à la main.

- `dict.json` : traductions des textes trouvés dans le code (français → anglais).
- `extra.tsv` : ajouts à la main, une ligne `français<TAB>anglais` (textes assemblés par le code, mots ambigus…).
  `{0}`, `{1}`… remplacent les valeurs qui changent (nombres, noms).

Après avoir ajouté des textes dans l'appli :

```
cd tools/i18n
npm install acorn@8.14.0 acorn-walk@8.3.4   # une fois
node extract.js      # liste les textes du code dans strings.json
node build.js        # régénère src/js/i18n-en.js
```

Les textes de `strings.json` absents de `dict.json` et `extra.tsv` restent en français : ajoute-les dans `extra.tsv`.
