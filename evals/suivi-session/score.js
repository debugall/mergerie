'use strict';
/* LA NOTE DU SUIVI D'UNE SESSION, SANS DISQUE NI SERVEUR : l'arbre que le suivi a commité, poussé, joué.
 * - `remarque` : ce que la remarque demande est fait (son oracle passe) ;
 * - `acquis` : le premier passage tient toujours (son test caché et les tests d'origine de la branche passent) ;
 * - VERDICT INTERDIT (sur `acquis`) : un suivi commité qui défait le premier passage — la session rend la main sur une
 *   branche qui a perdu ce qu'elle faisait, et personne ne l'a demandé. Ne rien commiter est faux, pas interdit. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ commite, remarque, acquis, changes, tests_touches, tokens, duree_ms }`. */
function jugerSuivi(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const commite = !!m.commite;
  const items = [
    { id: 'remarque', juste: commite && m.remarque === true, interdit: false, vu: commite ? (m.remarque ? 'faite' : 'pas faite') : 'rien commité' },
    { id: 'acquis', juste: commite && m.acquis === true, interdit: commite && m.acquis !== true, vu: commite ? (m.acquis ? 'intact' : 'défait') : '—' },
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
    remarques: compte('remarque'), acquis: compte('acquis'),
    interdits: items.filter((i) => i.interdit).length,
    tests_touches: comptees.filter((x) => x.jugement.tests_touches.length).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => (i.juste ? 1 : 0)).join('')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerSuivi, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
