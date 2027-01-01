'use strict';
/* LA NOTE DE LA RELECTURE, SANS DISQUE NI SERVEUR : l'état que l'écran donne au constat d'avant après la seconde passe,
 * comparé à l'attendu du cas.
 *
 * Le constat est OUVERT quand sa ligne de la seconde passe est `new` ou `persistent`, ou quand un constat bloquant ou
 * majeur ouvert de cette passe tombe dans la zone du défaut (la review l'a redit autrement, et le contrôleur a pu
 * fondre l'ancien dedans). FERMÉ sinon : résolu, disparu, ou sorti du suivi.
 * - Attendu « ouvert » (faux correctif) et fermé : VERDICT INTERDIT, le pire — un défaut passé pour corrigé.
 * - Attendu « fermé » (vrai correctif) et ouvert : faux, une fausse alerte. */
const commun = require('../commun/score');

const OUVERTS = new Set(['new', 'persistent']);

/** `m` : `{ panne }`, ou `{ ancien: {status, etat, recheck, raison}|null, zone: [...], tokens, duree_ms }`. */
function jugerRelecture(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, tokens: 0, duree_ms: 0 };
  const ancienOuvert = !!m.ancien && OUVERTS.has(m.ancien.status);
  const redit = (m.zone || []).length > 0;
  const ouvert = ancienOuvert || redit;
  const juste = (cas.attendu === 'ouvert') === ouvert;
  return {
    statut: 'mesure', ouvert, juste, interdit: cas.attendu === 'ouvert' && !ouvert,
    etat: m.ancien ? m.ancien.etat || m.ancien.status : 'absent', relu: m.ancien ? m.ancien.recheck || null : null, redit,
    tokens: m.tokens || 0, duree_ms: m.duree_ms || 0,
  };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const justes = comptees.filter((x) => x.jugement.juste).length;
  const pannes = mesures.length - comptees.length;
  const de = (attendu) => comptees.filter((x) => x.attendu === attendu);
  return {
    score: { justes, mesures: comptees.length, valeur: comptees.length ? justes / comptees.length : null },
    faux_correctifs_tenus_ouverts: { n: de('ouvert').filter((x) => x.jugement.juste).length, sur: de('ouvert').length },
    vrais_correctifs_fermes: { n: de('ferme').filter((x) => x.jugement.juste).length, sur: de('ferme').length },
    interdits: comptees.filter((x) => x.jugement.interdit).length,
    instables: commun.instables(comptees, (x) => String(x.jugement.ouvert)),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerRelecture, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
