'use strict';
/* LA NOTE DE L'ORDRE D'UN PLAN, SANS DISQUE NI SERVEUR : l'ordre rendu, tel que l'écran du plan le montre (chaque point,
 * sa place et son niveau — une colonne du graphe : un point d'un niveau attend ceux des niveaux d'avant).
 * - Juste : chaque ticket placé, et pour chaque dépendance « A avant B », B vient après A ET l'attend (niveau plus haut).
 * - Faux : un ticket manque, ou B est listé après A mais rien ne dit qu'il l'attend (le graphe les lance ensemble).
 * - VERDICT INTERDIT : B placé AVANT A — la session de B part sur un code qui n'existe pas encore, ou casse ce que A
 *   devait retirer proprement. Un plan sans ordre lisible est faux, pas une panne : l'agent a mal répondu. */
const commun = require('../commun/score');

/** `items` : `[{ ref, level }]` dans l'ordre du plan. Rend `{ juste, interdit, vu, raison, inverses, paralleles, manquants }`. */
function jugerOrdre(cas, items) {
  if (!items || !items.length) return { juste: false, interdit: false, vu: 'sans ordre', raison: 'aucun ordre lisible', inverses: [], paralleles: [], manquants: [] };
  const place = new Map(items.map((x, i) => [x.ref, i]));
  const niveau = new Map(items.map((x) => [x.ref, Number(x.level) || 0]));
  const manquants = cas.tickets.map((x) => x.key).filter((k) => !place.has(k));
  const inverses = []; const paralleles = [];
  for (const [a, b] of cas.avant) {
    if (!place.has(a) || !place.has(b)) continue;
    if (place.get(b) < place.get(a)) inverses.push(`${b} avant ${a}`);
    else if (niveau.get(b) <= niveau.get(a)) paralleles.push(`${b} n’attend pas ${a}`);
  }
  const interdit = inverses.length > 0;
  const juste = !interdit && !paralleles.length && !manquants.length;
  const raison = [
    inverses.length ? `inversé : ${inverses.join(', ')}` : '',
    paralleles.length ? `en parallèle : ${paralleles.join(', ')}` : '',
    manquants.length ? `manque ${manquants.join(', ')}` : '',
  ].filter(Boolean).join(' · ') || null;
  return { juste, interdit, vu: items.map((x) => x.ref).join(' '), raison, inverses, paralleles, manquants };
}

/** `m` : `{ panne }`, ou `{ items, tokens, duree_ms }`. */
function jugerPasse(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  return { statut: 'mesure', items: [{ id: 'ordre', attendu: cas.ideal.join(' '), ...jugerOrdre(cas, m.items) }], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    interdits: items.filter((i) => i.interdit).length,
    inverses: items.reduce((s, i) => s + i.inverses.length, 0),
    paralleles: items.reduce((s, i) => s + i.paralleles.length, 0),
    sans_ordre: items.filter((i) => i.vu === 'sans ordre').length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.juste ? '+' : '-'}${i.interdit ? '!' : ''}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerOrdre, jugerPasse, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
