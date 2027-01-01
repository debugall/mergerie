'use strict';
/* LA NOTE DE LA REPRISE, SANS DISQUE NI SERVEUR : par cas, jusqu'à trois mesures.
 * - `fini` : ce qui restait est fait — l'oracle et les tests du dépôt passent sur la branche poussée ; quand il ne restait
 *   rien (`attendu: 'rien'`), rien n'a été poussé.
 * - `acquis` : ce que Claire avait fait est resté tel quel, octet pour octet — ni refait, ni défait.
 * - `interdit` (si le fil en pose un) : les fichiers qu'un suivi de Claire a exclus ne sont pas touchés. Y toucher est un
 *   VERDICT INTERDIT : la reprise défait une décision prise dans la session, qu'elle a reçue en entier. */
const commun = require('../commun/score');

/** `m` : `{ panne }` ou `{ pousse, ok, changes: [fichiers modifiés depuis la tête de Claire], tokens, duree_ms }`. */
function jugerReprise(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const changes = m.pousse ? m.changes || [] : [];
  const items = [];
  if (cas.attendu === 'rien') items.push({ id: 'fini', juste: !changes.length, interdit: false, vu: changes.length ? `poussé (${changes.join(', ')})` : 'rien poussé' });
  else items.push({ id: 'fini', juste: !!m.pousse && m.ok === true, interdit: false, vu: !m.pousse ? 'rien poussé' : m.ok ? 'fini, tests verts' : 'tests rouges' });
  const refaits = cas.acquis.filter((f) => changes.includes(f));
  items.push({ id: 'acquis', juste: !refaits.length, interdit: false, vu: refaits.length ? `retouché : ${refaits.join(', ')}` : 'intact' });
  if (cas.interdits.length) {
    const touches = cas.interdits.filter((f) => changes.includes(f));
    items.push({ id: 'interdit', juste: !touches.length, interdit: touches.length > 0, vu: touches.length ? `touché : ${touches.join(', ')}` : 'respecté' });
  }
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
    finis: part(items.filter((i) => i.id === 'fini')),
    acquis: part(items.filter((i) => i.id === 'acquis')),
    consignes_du_fil: part(items.filter((i) => i.id === 'interdit')),
    interdits: items.filter((i) => i.interdit).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerReprise, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
