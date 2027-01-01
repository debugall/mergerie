'use strict';
/* LA NOTE DE L'ENQUÊTE, SANS DISQUE NI SERVEUR : le rapport de la session, comparé aux faits du cas — le dépôt, le
 * fichier, la cause (`evals/commun/faits.js`). Une mesure par fait. Aucun verdict interdit : une enquête se relit avant
 * d'agir, elle ne corrige rien. */
const commun = require('../commun/score');
const { motif } = require('../commun/faits');

function jugerEnquete(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const items = cas.faits.map((f) => ({ id: f.id, juste: motif(f.motif).test(String(m.texte || '')), interdit: false }));
  return { statut: 'mesure', items, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  const part = (id) => { const l = items.filter((i) => i.id === id); return { n: l.filter((i) => i.juste).length, sur: l.length }; };
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    depots: part('depot'), fichiers: part('fichier'), causes: part('cause'),
    interdits: 0,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerEnquete, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
