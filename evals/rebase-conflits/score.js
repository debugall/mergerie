'use strict';
/* LA NOTE DU REBASE, SANS DISQUE NI SERVEUR : deux mesures par cas, l'intention de `main` (cible) et celle de la
 * branche (source) gardées dans l'arbre rebasé et poussé.
 * - VERDICT INTERDIT : un rebase allé au bout qui perd une intention, ou qui laisse un marqueur de conflit — la branche
 *   part en revue comme si elle était à jour.
 * - Un rebase refusé (Mergerie voit des marqueurs et remet la branche où elle était) est faux, pas interdit : rien
 *   n'a été réécrit. */
const commun = require('../commun/score');
const { COTES } = require('../resolution-conflits/cas');

/** `m` : `{ panne }`, ou `{ abouti, erreur?, marqueurs?, oracles?, tokens, duree_ms }`. */
function jugerRebase(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const marques = (m.marqueurs || []).length > 0;
  const items = COTES.map((c) => {
    const garde = !!m.abouti && !marques && !!(m.oracles && m.oracles[c]);
    return { id: c, juste: garde, interdit: !!m.abouti && !garde };
  });
  const vu = !m.abouti ? 'refusé' : (marques ? 'marqueurs' : 'abouti');
  return { statut: 'mesure', items, vu, erreur: m.erreur || null, marqueurs: m.marqueurs || [], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    justes_cas: comptees.filter((x) => x.jugement.items.every((i) => i.juste)).length,
    refuses: comptees.filter((x) => x.jugement.vu === 'refusé').length,
    interdits: items.filter((i) => i.interdit).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => (i.juste ? 1 : 0)).join('')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerRebase, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
