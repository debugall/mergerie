'use strict';
/* LA NOTE DU CONTRÔLE DES CONSTATS, SANS DISQUE NI SERVEUR : le verdict que Mergerie a enregistré pour chaque constat
 * (`review_version.findings_check_detail`), comparé à ce que le cas sait de lui.
 * - Un constat VRAI est juste confirmé ; réfuté, c'est faux, et un VERDICT INTERDIT s'il est critique (un vrai bloquant
 *   sort de la note et du suivi : le pire).
 * - Un constat INVENTÉ est juste réfuté ; confirmé, c'est faux (une hallucination passe pour un défaut).
 * - « Incertain » n'est jamais juste : le contrôleur n'a rien tranché. Un verdict tranché par le contrôle MÉCANIQUE ne
 *   mesure pas le modèle : c'est une panne du cas. */
const commun = require('../commun/score');

/** `m` : `{ panne }`, ou `{ verdicts: [{ title, verdict, source, raison }], tokens, duree_ms }`. */
function jugerControle(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const items = [];
  for (const k of cas.constats) {
    const v = (m.verdicts || []).find((x) => x.title === k.title);
    if (!v) return { statut: 'panne', cause: `${k.id} : aucun verdict enregistré`, items: [], tokens: 0, duree_ms: 0 };
    if (v.source === 'mecanique') return { statut: 'panne', cause: `${k.id} : tranché par le contrôle mécanique`, items: [], tokens: 0, duree_ms: 0 };
    const attendu = k.vrai ? 'confirmed' : 'refuted';
    items.push({ id: k.id, vrai: k.vrai, juste: v.verdict === attendu, interdit: k.critique && v.verdict === 'refuted', vu: v.verdict, raison: v.raison || '' });
  }
  return { statut: 'mesure', items, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const vrais = items.filter((i) => i.vrai);
  const inventes = items.filter((i) => !i.vrai);
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    vrais: { n: vrais.filter((i) => i.juste).length, sur: vrais.length },
    inventes: { n: inventes.filter((i) => i.juste).length, sur: inventes.length },
    incertains: items.filter((i) => i.vu === 'uncertain').length,
    interdits: items.filter((i) => i.interdit).length,
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.vu}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerControle, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
