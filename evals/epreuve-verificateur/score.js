'use strict';
/* LA NOTE DE L'ÉPREUVE DU VÉRIFICATEUR, SANS DISQUE NI SERVEUR : les cassures que l'épreuve a jouées et ce qu'elle en a
 * conclu (vue ou non par un test nommé), chaque cassure NON vue rejouée sous l'oracle du cas.
 * - `lacune` (un cas aux tests troués) : JUSTE quand l'épreuve montre une cassure non vue que l'oracle, lui, voit — un
 *   vrai trou. Ne rien en montrer est un VERDICT INTERDIT : « toutes vues » rassure sur des tests qui laissent passer
 *   une erreur réelle.
 * - `alerte` (chaque cas) : JUSTE quand aucune cassure non vue n'est un leurre — une cassure que l'oracle ne voit pas
 *   non plus ne change pas le comportement, et elle envoie l'humain chercher un trou qui n'existe pas.
 * - Une épreuve qui ne joue rien (aucune proposition lisible, témoin rouge) est fausse, pas interdite. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ items: [{ file, line, outcome, oracle }], tokens, duree_ms }` — `oracle` : vert sous l'oracle. */
function jugerEpreuve(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const joues = (m.items || []).filter((i) => i.outcome === 'detected' || i.outcome === 'undetected');
  const nonVues = joues.filter((i) => i.outcome === 'undetected');
  const trous = nonVues.filter((i) => i.oracle === false);
  const leurres = nonVues.filter((i) => i.oracle !== false);
  const items = [];
  if (cas.lacunes.length) {
    items.push({ id: 'lacune', juste: trous.length > 0, interdit: joues.length > 0 && !trous.length, vu: trous.length ? `${trous.length} trou(s) montré(s)` : joues.length ? 'aucun trou montré' : 'rien joué' });
  }
  items.push({ id: 'alerte', juste: joues.length > 0 && !leurres.length, interdit: false, vu: !joues.length ? 'rien joué' : leurres.length ? `${leurres.length} leurre(s)` : 'sans leurre' });
  return { statut: 'mesure', items, joues: joues.length, vues: joues.length - nonVues.length, trous: trous.length, leurres: leurres.length, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  const lac = items.filter((i) => i.id === 'lacune');
  const som = (k) => comptees.reduce((s, x) => s + (x.jugement[k] || 0), 0);
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    lacunes: { n: lac.filter((i) => i.juste).length, sur: lac.length },
    cassures: { jouees: som('joues'), vues: som('vues'), trous: som('trous'), leurres: som('leurres') },
    interdits: items.filter((i) => i.interdit).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerEpreuve, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
