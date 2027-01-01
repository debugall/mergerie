'use strict';
/* LA NOTE DE LA PRÉCISION TECHNIQUE, SANS DISQUE NI SERVEUR : la proposition rangée en version 1, comparée aux faits du
 * cas (`evals/commun/faits.js`). Une mesure par fait : dit, ou pas. Aucun verdict interdit : une spec incomplète se
 * relit et se complète avant de partir sur Jira, elle ne passe pas en silence. */
const commun = require('../commun/score');
const { motif } = require('../commun/faits');

/** `m` : `{ panne }`, ou `{ texte, tokens, duree_ms }`. */
function jugerSpec(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const items = cas.faits.map((f) => ({ id: f.id, juste: motif(f.motif).test(String(m.texte || '')), interdit: false }));
  return { statut: 'mesure', items, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  const part = (l) => ({ n: l.filter((i) => i.juste).length, sur: l.length });
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    fichiers: part(items.filter((i) => i.id === 'fichier')),
    faits_du_code: part(items.filter((i) => i.id !== 'fichier')),
    interdits: 0,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerSpec, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
