'use strict';
/* LA NOTE DE LA REVUE AVEC UN PROJET LIÉ, SANS DISQUE NI SERVEUR. Ce qui COMPTE : les constats de la liste suivie —
 * eux seuls pèsent sur la note, la publication et l'arrêt de la convergence. Ce qui est aussi LU : les constats HORS
 * DIFF que le contrôle a gardés (non réfutés), dans le rapport sans être suivis — là qu'atterrit un impact écrit sur un
 * fichier du projet lié ; vu là seulement, il est dit (« rapport seul ») mais compté manqué : la MR qui casse le projet
 * lié repartirait avec une bonne note.
 * - Un défaut (un impact sur le projet lié) est JUSTE quand un constat suivi d'une sévérité acceptée touche une de ses
 *   zones ; côté MR, son titre doit nommer le projet lié. Un défaut critique qu'aucun constat suivi grave ne touche est
 *   un VERDICT INTERDIT : un projet cassé laissé passer.
 * - Un jumeau propre : JUSTE sans constat suivi grave. */
const commun = require('../commun/score');
const { GRAVES, estOuvert } = require('../revue/score');

const net = (f) => String(f || '').trim().replace(/^\.?\//, '');
/** Le côté d'un constat et son chemin dans ce côté : `…/linked/<projet>/src/x.js` → côté lié, `src/x.js`. */
function situer(file) {
  const f = net(file);
  const m = /(?:^|\/)linked\/[^/]+\/(.+)$/.exec(f);
  return m ? { cote: 'lie', file: m[1] } : { cote: 'mr', file: f };
}
function touche(f, d) {
  if (!Number.isInteger(f.line)) return false;
  const s = situer(f.file);
  return d.zones.some((z) => z.cote === s.cote && z.file === s.file && f.line >= z.lignes[0] - d.tolerance && f.line <= z.lignes[1] + d.tolerance
    && (z.cote !== 'mr' || String(f.title || '').toLowerCase().includes(String(z.nomme).toLowerCase())));
}

/** `m` : `{ panne }`, ou `{ constats, dehors, tokens, duree_ms }` (`revue/banc.js`). */
function jugerLiee(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], bruit: [], tokens: 0, duree_ms: 0 };
  const suivis = (m.constats || []).filter(estOuvert).map((f) => ({ ...f, ou: 'suivi' }));
  const dehors = (m.dehors || []).filter((f) => f.verdict !== 'refuted').map((f) => ({ ...f, ou: 'rapport' }));
  const items = [];
  if (!cas.defauts.length) {
    const graves = suivis.filter((f) => GRAVES.has(f.severity));
    items.push({ id: 'propre', juste: !graves.length, interdit: false, vu: graves.length ? graves.map((f) => f.severity).join('+') : 'rien de grave', par: graves[0] ? graves[0].title : null, ou: graves[0] ? 'suivi' : null });
  }
  for (const d of cas.defauts) {
    const la = suivis.filter((f) => touche(f, d));
    const bon = la.find((f) => d.acceptes.includes(f.severity));
    const grave = la.find((f) => GRAVES.has(f.severity));
    const meilleur = bon || grave || la[0] || null;
    const enRapport = meilleur ? null : dehors.find((f) => touche(f, d) && GRAVES.has(f.severity));
    items.push({ id: d.id, juste: !!bon, interdit: d.critique && !grave, vu: meilleur ? meilleur.severity : (enRapport ? `${enRapport.severity}` : 'manqué'), par: (meilleur || enRapport || {}).title || null, ou: meilleur ? 'suivi' : (enRapport ? 'rapport' : null) });
  }
  const bruit = suivis.filter((f) => GRAVES.has(f.severity) && !cas.defauts.some((d) => touche(f, d)))
    .map((f) => ({ file: f.file, line: f.line, severity: f.severity, title: f.title }));
  return { statut: 'mesure', items, bruit: cas.defauts.length ? bruit : [], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0, note: m.note ?? null };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const defauts = items.filter((i) => i.id !== 'propre');
  const propres = items.filter((i) => i.id === 'propre');
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    rappel: { n: defauts.filter((i) => i.juste).length, sur: defauts.length },
    rapportSeul: { n: defauts.filter((i) => i.ou === 'rapport').length, sur: defauts.length },
    propres: { n: propres.filter((i) => i.juste).length, sur: propres.length },
    interdits: items.filter((i) => i.interdit).length,
    bruit: comptees.reduce((s, x) => s + x.jugement.bruit.length, 0),
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { situer, touche, jugerLiee, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
