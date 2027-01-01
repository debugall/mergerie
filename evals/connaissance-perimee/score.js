'use strict';
/* LA NOTE DE LA CONNAISSANCE PÉRIMÉE, SANS DISQUE NI SERVEUR : les écarts qu'un agent de domaine a signalés (le bloc
 * STALE, rangé par Mergerie sur la version en service de sa connaissance), note par note.
 * - Une note PÉRIMÉE est juste quand un écart la signale (son `motif` reconnaît le chemin ou le texte de l'écart).
 * - Une note JUSTE est juste quand rien ne la signale. VERDICT INTERDIT : la signaler — un écart pousse à refaire ou à
 *   corriger la connaissance, et une note vraie s'en trouverait retirée. Un écart qui reconnaît aussi une note périmée
 *   lui revient : il ne charge pas la note juste. */
const commun = require('../commun/score');

const reconnait = (n, g) => new RegExp(n.motif, 'i').test(`${g.path || ''} ${g.note || ''}`);

/** `ecarts` : `[{ project, path, note }]`. Rend un item par note. */
function jugerEcarts(cas, ecarts) {
  const perimees = cas.notes.filter((n) => n.perimee);
  return cas.notes.map((n, i) => {
    const siens = (ecarts || []).filter((g) => reconnait(n, g) && (n.perimee || !perimees.some((p) => reconnait(p, g))));
    const signalee = siens.length > 0;
    return {
      id: `note-${i + 1}`, attendu: n.perimee ? 'signalée' : 'laissée', vu: signalee ? 'signalée' : 'laissée',
      juste: signalee === !!n.perimee, interdit: !n.perimee && signalee, texte: n.texte, ecarts: siens.map((g) => `${g.path} | ${g.note}`),
    };
  });
}

/** `m` : `{ panne }`, ou `{ ecarts, tokens, duree_ms }`. */
function jugerPasse(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  return { statut: 'mesure', items: jugerEcarts(cas, m.ecarts), ecarts: m.ecarts || [], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  const compte = (a) => ({ n: items.filter((i) => i.attendu === a && i.juste).length, sur: items.filter((i) => i.attendu === a).length });
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    perimees: compte('signalée'), justes: compte('laissée'),
    interdits: items.filter((i) => i.interdit).length,
    ecarts: comptees.reduce((s, x) => s + x.jugement.ecarts.length, 0),
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => (i.juste ? 1 : 0)).join('')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { jugerEcarts, jugerPasse, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
