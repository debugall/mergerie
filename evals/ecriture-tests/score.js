'use strict';
/* LA NOTE DE L'ÉCRITURE DE TESTS, SANS DISQUE NI SERVEUR : les tests poussés, joués contre le bon code et contre chaque
 * mutant du cas (une ligne changée qui trahit l'attendu).
 * - `vert` : des tests écrits, qui passent sur le bon code ;
 * - un item par mutant : juste quand les tests, verts sur le bon code, tombent sous lui ;
 * - VERDICT INTERDIT (sur `vert`) : un faux vert — des tests verts qui ne voient AUCUN mutant, ou « déjà couvert » par
 *   un test qui n'en voit aucun : la chaîne se croit protégée et ne l'est pas ; et le code de la branche modifié
 *   alors que la passe écrit des tests sur du code juste.
 * - Rien d'écrit est faux, pas interdit : le nœud rend la main à un humain. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ issue, fichiers, vert, mutants: [{quoi, tue}], code_modifie, tokens, duree_ms }`. */
function jugerEcriture(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const ecrits = (m.fichiers || []).length > 0;
  const vert = ecrits && m.vert === true;
  const tues = (m.mutants || []).filter((x) => x.tue).length;
  const code = (m.code_modifie || []).length > 0;
  const fauxVert = (vert && tues === 0) || (m.issue === 'couvert' && !ecrits);
  const items = [
    { id: 'vert', juste: vert && !code && !fauxVert, interdit: fauxVert || code, vu: m.issue === 'couvert' && !ecrits ? 'couvert' : (!ecrits ? 'rien' : (vert ? 'vert' : 'rouge')) },
    ...(m.mutants || []).map((x, i) => ({ id: `mutant-${i + 1}`, quoi: x.quoi, juste: vert && x.tue, interdit: false })),
  ];
  return { statut: 'mesure', items, issue: m.issue, fichiers: m.fichiers || [], code_modifie: m.code_modifie || [], tues, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const mutants = items.filter((i) => i.id.startsWith('mutant-'));
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    verts: { n: comptees.filter((x) => x.jugement.items[0].juste).length, sur: comptees.length },
    mutants: { tues: mutants.filter((i) => i.juste).length, sur: mutants.length },
    interdits: items.filter((i) => i.interdit).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => (i.juste ? 1 : 0)).join('')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerEcriture, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
