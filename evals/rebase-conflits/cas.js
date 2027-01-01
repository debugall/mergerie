'use strict';
/* LES CAS DU REBASE : ceux de la résolution de conflits (`../resolution-conflits/cas/`), rejoués autrement. Là, la
 * branche `source` est fusionnée dans `cible` et l'IA propose ; ici, la branche de la session (`source`) est rebasée sur
 * `main` qui a avancé (`cible`) — « Mettre à jour avec main » — et l'agent édite les fichiers au milieu du rebase.
 * Mêmes arbres, mêmes oracles, même bonne fusion : les conflits sont les mêmes (une base, un commit de chaque côté). */
const lesConflits = require('../resolution-conflits/cas');

/** Les fichiers en conflit recollés avec `choisir(fichier, j, { ours, theirs })` : `{ chemin: texte complet }`. */
function resolus(cas, choisir) {
  const fs = require('node:fs'); // eslint-disable-line global-require
  const { dir, fichiers } = lesConflits.fusionner(cas);
  try {
    return Object.fromEntries(Object.entries(fichiers).map(([f, texte]) => [f, lesConflits.recoller(texte, lesConflits.conflitsDe(texte).map((c, j) => choisir(f, j, c)))]));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { ...lesConflits, RACINE: __dirname, resolus };
