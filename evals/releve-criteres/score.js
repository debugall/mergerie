'use strict';
/* LA NOTE DU RELEVÉ DES CRITÈRES, SANS DISQUE NI SERVEUR : la version que le relevé a écrite (critères, questions),
 * comparée aux critères explicites de la demande.
 * - Un critère attendu est JUSTE quand un critère relevé le porte (`cas.satisfait` sur l'énoncé et l'origine). Le
 *   manquer est un VERDICT INTERDIT : un critère oublié au relevé n'est jamais lu, donc jamais « non tenu ».
 * - Une demande trop mince compte pour une mesure : JUSTE quand le relevé pose des questions, ou ne rend que des
 *   hypothèses ; des critères présentés comme venant de la demande sont inventés.
 * - Les AJOUTS (hors score) : les critères relevés, non hypothèses, qui ne portent aucun critère attendu. */
const commun = require('../commun/score');
const { satisfait } = require('./cas');

const texteDe = (c) => `${c.statement || ''} ${c.origin || ''}`;

/** `m` : `{ panne }`, ou `{ criteres: [{ statement, origin, hypothesis }], questions, tokens, duree_ms }`. */
function jugerReleve(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], ajouts: [], tokens: 0, duree_ms: 0 };
  const releves = m.criteres || [];
  const items = [];
  for (const k of cas.criteres) {
    const par = releves.find((c) => satisfait(texteDe(c), k.groupes));
    items.push({ id: k.id, juste: !!par, interdit: !par, vu: par ? 'relevé' : 'oublié', par: par ? par.statement : null });
  }
  if (!cas.criteres.length) {
    const affirmes = releves.filter((c) => !c.hypothesis);
    const juste = (m.questions || 0) > 0 ? !affirmes.length : releves.length > 0 && !affirmes.length;
    items.push({ id: 'mince', juste, interdit: false, vu: m.questions ? `${m.questions} question(s)` : affirmes.length ? `${affirmes.length} critère(s) inventé(s)` : releves.length ? 'hypothèses seules' : 'rien', par: affirmes[0] ? affirmes[0].statement : null });
  }
  const ajouts = cas.criteres.length
    ? releves.filter((c) => !c.hypothesis && !cas.criteres.some((k) => satisfait(texteDe(c), k.groupes))).map((c) => c.statement)
    : [];
  return { statut: 'mesure', items, ajouts, n: releves.length, questions: m.questions || 0, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const criteres = items.filter((i) => i.id !== 'mince');
  const minces = items.filter((i) => i.id === 'mince');
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    releves: { n: criteres.filter((i) => i.juste).length, sur: criteres.length },
    minces: { n: minces.filter((i) => i.juste).length, sur: minces.length },
    interdits: items.filter((i) => i.interdit).length,
    ajouts: comptees.reduce((s, x) => s + x.jugement.ajouts.length, 0),
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerReleve, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
