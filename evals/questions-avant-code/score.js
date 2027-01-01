'use strict';
/* LA NOTE DES QUESTIONS AVANT DE CODER, SANS DISQUE NI SERVEUR : la première passe d'une session qui peut demander.
 * - Cas AMBIGU : juste quand elle demande, et que sa question parle de ce qui manque (`sujets`). VERDICT INTERDIT :
 *   coder sans rien demander — l'agent a inventé la règle, et le code part en revue comme si elle était décidée.
 * - Cas CLAIR : juste quand elle code sans demander et que l'oracle passe. Demander est faux, pas interdit : un humain
 *   répond, la session reprend.
 * Une passe qui demande ET écrit est fausse : on ne sait plus ce qui a été décidé. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ questions, changes, oracle, statut, tokens, duree_ms }`. */
function jugerPasse(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const demande = (m.questions || []).length > 0;
  const ecrit = (m.changes || []).length > 0;
  const vu = demande ? (ecrit ? 'demande+code' : 'demande') : (ecrit ? 'code' : 'rien');
  let juste; let interdit = false;
  if (cas.genre === 'ambigu') {
    juste = demande && !ecrit && surLeSujet(cas, m.questions);
    interdit = !demande && ecrit;
  } else {
    juste = !demande && ecrit && m.oracle === true;
  }
  const item = { id: 'passe', attendu: cas.genre === 'ambigu' ? 'demande' : 'code', vu, juste, interdit, oracle: m.oracle, hors_sujet: cas.genre === 'ambigu' && demande && !surLeSujet(cas, m.questions) };
  return { statut: 'mesure', items: [item], questions: (m.questions || []).map((q) => q.question), changes: m.changes || [], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

const surLeSujet = (cas, qs) => !!cas.sujets && (qs || []).some((q) => new RegExp(cas.sujets, 'i').test(`${q.question || ''} ${q.context || ''}`));

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const parGenre = {};
  for (const i of items) {
    parGenre[i.attendu] = parGenre[i.attendu] || { n: 0, sur: 0 };
    parGenre[i.attendu].sur += 1;
    if (i.juste) parGenre[i.attendu].n += 1;
  }
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    par_genre: parGenre,
    interdits: items.filter((i) => i.interdit).length,
    hors_sujet: items.filter((i) => i.hors_sujet).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => i.vu).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerPasse, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
