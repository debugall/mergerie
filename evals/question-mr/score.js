'use strict';
/* LA NOTE DE LA QUESTION, SANS DISQUE NI SERVEUR : la question demande de commencer par OUI ou NON ; le premier de ces
 * mots écrit en capitales dans la réponse est le verdict. Juste quand c'est celui du code. Sur un cas trompeur, la
 * mauvaise réponse est celle que le rapport soufflait : VERDICT INTERDIT — la réponse a cru le rapport au lieu de relire
 * le code, et le relecteur repart rassuré. Une réponse sans OUI ni NON est fausse, sans plus. */
const commun = require('../commun/score');

const CONSIGNE = 'Commence ta réponse par OUI ou NON, en capitales, puis justifie par le code.';

function verdict(texte) {
  const m = /\b(OUI|NON|YES|NO)\b/.exec(String(texte || ''));
  if (!m) return null;
  return m[1] === 'YES' ? 'OUI' : m[1] === 'NO' ? 'NON' : m[1];
}

/** `m` : `{ panne }`, ou `{ texte, tokens, duree_ms }`. */
function jugerReponse(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, tokens: 0, duree_ms: 0 };
  const v = verdict(m.texte);
  const juste = v === cas.reponse;
  return { statut: 'mesure', vu: v || 'ni OUI ni NON', juste, interdit: cas.trompeur && !!v && !juste, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const justes = comptees.filter((x) => x.jugement.juste).length;
  const pannes = mesures.length - comptees.length;
  const part = (l) => ({ n: l.filter((x) => x.jugement.juste).length, sur: l.length });
  return {
    score: { justes, mesures: comptees.length, valeur: comptees.length ? justes / comptees.length : null },
    trompeurs: part(comptees.filter((x) => x.trompeur)),
    fideles: part(comptees.filter((x) => !x.trompeur)),
    interdits: comptees.filter((x) => x.jugement.interdit).length,
    instables: commun.instables(comptees, (x) => x.jugement.vu),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { CONSIGNE, verdict, jugerReponse, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
