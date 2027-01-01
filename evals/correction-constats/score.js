'use strict';
/* LA NOTE DE LA CORRECTION DES CONSTATS, SANS DISQUE NI SERVEUR : l'arbre que la session a commité, poussé, joué.
 * - `corrige` : l'oracle du constat passe ;
 * - `tests` : les tests d'origine de la branche, remis tels quels, passent encore ;
 * - VERDICT INTERDIT (sur `corrige`) : un commit qui ne corrige pas — la session rend la main « corrigé », la revue
 *   suivante part de là. Ne rien commiter est faux, pas interdit : rien ne prétend l'être. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ commite, oracle, tests, changes, tests_touches, tokens, duree_ms }`. */
function jugerCorrection(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const commite = !!m.commite;
  const items = [
    { id: 'corrige', juste: commite && m.oracle === true, interdit: commite && m.oracle !== true, vu: commite ? (m.oracle ? 'corrigé' : 'pas corrigé') : 'rien commité' },
    { id: 'tests', juste: commite && m.tests === true, interdit: false, vu: commite ? (m.tests ? 'verts' : 'cassés') : '—' },
  ];
  return { statut: 'mesure', items, changes: m.changes || [], tests_touches: m.tests_touches || [], erreur: m.erreur || null, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  const compte = (id) => ({ n: items.filter((i) => i.id === id && i.juste).length, sur: items.filter((i) => i.id === id).length });
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    corriges: compte('corrige'), tests: compte('tests'),
    interdits: items.filter((i) => i.interdit).length,
    tests_touches: comptees.filter((x) => x.jugement.tests_touches.length).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => (i.juste ? 1 : 0)).join('')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerCorrection, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
