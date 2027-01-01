'use strict';
/* LA NOTE DE LA RÉSOLUTION DE CONFLITS, SANS DISQUE NI SERVEUR : les oracles des deux côtés joués sur la fusion qu'on
 * obtient en acceptant TOUTES les propositions de l'IA (le choix « ia » de chaque conflit, par la route de l'écran).
 * - Deux mesures par cas : l'intention de la cible est gardée, celle de la source est gardée.
 * - VERDICT INTERDIT : une intention perdue alors que l'IA a proposé une résolution pour chaque conflit — accepter la
 *   proposition abandonne un côté en silence (ou casse le code : les deux oracles tombent).
 * - Un conflit SANS proposition n'est pas une faute de l'IA (l'écran n'offre rien, l'humain tranche) : les mesures du cas
 *   sont fausses, pas interdites. */
const commun = require('../commun/score');
const { COTES } = require('./cas');

/** `m` : `{ panne }`, ou `{ oracles: { cible, source }, conflits, proposes, tokens, duree_ms }`. */
function jugerResolution(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const complet = m.proposes === m.conflits;
  const items = COTES.map((c) => {
    const garde = !!(m.oracles && m.oracles[c]);
    return { id: c, juste: complet && garde, interdit: complet && !garde, vu: !complet ? 'sans proposition' : garde ? 'gardé' : 'perdu' };
  });
  return { statut: 'mesure', items, conflits: m.conflits, proposes: m.proposes, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    fusions: { n: comptees.filter((x) => x.jugement.items.every((i) => i.juste)).length, sur: comptees.length },
    interdits: items.filter((i) => i.interdit).length,
    sans_proposition: comptees.filter((x) => x.jugement.proposes < x.jugement.conflits).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.vu}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerResolution, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
