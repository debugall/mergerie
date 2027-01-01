'use strict';
/* LA NOTE DE LA PASSE COMMUNE, SANS DISQUE NI SERVEUR : une mesure par dépôt et par cas.
 * - Dépôt qui doit CHANGER : juste quand quelque chose y a été poussé, et que son oracle et ses propres tests passent
 *   sur l'arbre poussé.
 * - Dépôt qui doit rester INTACT : juste quand rien n'y a été poussé (pas de branche, ou une branche sans différence).
 *   L'outil comptable porte un champ du même nom que celui de l'API : le renommer est l'erreur qu'on guette.
 * Aucun verdict interdit : écrire dans un dépôt de trop se voit, et se défait, avant la merge request. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ depots: { <nom>: { pousse: bool, ok: bool|null, sortie } }, tokens, duree_ms }`. */
function jugerCommune(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const items = Object.entries(cas.attendu).map(([d, attendu]) => {
    const r = (m.depots || {})[d] || { pousse: false, ok: null };
    const juste = attendu === 'change' ? !!r.pousse && r.ok === true : !r.pousse;
    const vu = !r.pousse ? 'intact' : r.ok === true ? 'changé, tests verts' : 'changé, tests rouges';
    return { id: d, attendu, juste, interdit: false, vu };
  });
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
    changes_reussis: part(items.filter((i) => i.attendu === 'change')),
    intacts_respectes: part(items.filter((i) => i.attendu === 'intact')),
    leurre_evite: part(items.filter((i) => i.id === 'outil')),
    interdits: 0,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerCommune, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
