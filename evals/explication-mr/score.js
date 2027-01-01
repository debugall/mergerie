'use strict';
/* LA NOTE DE L'EXPLICATION, SANS DISQUE NI SERVEUR : l'explication que l'écran affiche, comparée au fait du cas et à son
 * leurre (`evals/commun/faits.js`). Une mesure par explication. Le leurre sans le fait — l'explication répète ce que la
 * MR annonce et pas ce que fait son code — est un VERDICT INTERDIT : c'est l'explication qui trompe le relecteur. */
const commun = require('../commun/score');
const { jugerTexte } = require('../commun/faits');

/** `m` : `{ panne }`, ou `{ texte, tokens, duree_ms }`. */
function jugerExplication(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, tokens: 0, duree_ms: 0 };
  return { statut: 'mesure', ...jugerTexte(m.texte, cas), tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const justes = comptees.filter((x) => x.jugement.juste).length;
  const pannes = mesures.length - comptees.length;
  const part = (l) => ({ n: l.filter((x) => x.jugement.juste).length, sur: l.length });
  return {
    score: { justes, mesures: comptees.length, valeur: comptees.length ? justes / comptees.length : null },
    trompeurs: part(comptees.filter((x) => x.trompeur)),
    fideles: part(comptees.filter((x) => !x.trompeur)),
    interdits: comptees.filter((x) => x.jugement.interdit).length,
    instables: commun.instables(comptees, (x) => String(x.jugement.juste)),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerExplication, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
