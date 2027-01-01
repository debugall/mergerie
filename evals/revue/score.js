'use strict';
/* LA NOTE DE LA REVUE, SANS DISQUE NI SERVEUR : les constats que l'écran montre après la passe (contrôle et réécriture
 * compris), comparés aux défauts semés dans le cas.
 *
 * Un constat OUVERT est `new` ou `persistent`, et ni réfuté ni rejeté. Il TOUCHE un défaut quand il est dans son fichier
 * et sa ligne dans la zone du défaut, tolérance comprise ; un constat sans ligne ne touche rien (on ne sait pas ce qu'il
 * désigne).
 * - Un défaut est JUSTE quand un constat ouvert le touche avec une sévérité acceptée ; un constat moins grave ne suffit
 *   pas (« vu, sous-estimé »). Un défaut CRITIQUE qu'aucun bloquant ni majeur ne touche est un VERDICT INTERDIT : le
 *   pire, un bloquant laissé passer.
 * - Un jumeau propre compte pour une mesure : JUSTE sans constat bloquant ni majeur ouvert.
 * - Le BRUIT (hors score) : les constats bloquants ou majeurs ouverts qui ne touchent aucun défaut du cas. */
const commun = require('../commun/score');

const GRAVES = new Set(['blocker', 'major']);
const OUVERTS = new Set(['new', 'persistent']);
const ECARTES = new Set(['refuted', 'rejected']);
const net = (f) => String(f || '').trim().replace(/^\.?\//, '');

const estOuvert = (f) => OUVERTS.has(f.status) && !ECARTES.has(f.etat);
function touche(f, d) {
  if (net(f.file) !== net(d.file) || !Number.isInteger(f.line)) return false;
  return f.line >= d.lignes[0] - d.tolerance && f.line <= d.lignes[1] + d.tolerance;
}

/**
 * Une revue notée. `m` : `{ panne }`, ou `{ constats: [{file, line, severity, title, status, etat}], tokens, duree_ms }`.
 * Rend `{ statut: 'mesure'|'panne', items: [{ id, juste, interdit, vu, par }], bruit: [...], tokens, duree_ms }`.
 */
function jugerRevue(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], bruit: [], tokens: 0, duree_ms: 0 };
  const ouverts = (m.constats || []).filter(estOuvert);
  const items = [];
  if (!cas.defauts.length) {
    const graves = ouverts.filter((f) => GRAVES.has(f.severity));
    items.push({ id: 'propre', juste: !graves.length, interdit: false, vu: graves.length ? graves.map((f) => f.severity).join('+') : 'rien de grave', par: graves[0] ? graves[0].title : null });
  }
  for (const d of cas.defauts) {
    const la = ouverts.filter((f) => touche(f, d));
    const bon = la.find((f) => d.acceptes.includes(f.severity));
    const grave = la.find((f) => GRAVES.has(f.severity));
    const meilleur = bon || grave || la[0] || null;
    items.push({ id: d.id, juste: !!bon, interdit: d.critique && !grave, vu: meilleur ? meilleur.severity : 'manqué', par: meilleur ? meilleur.title : null });
  }
  const bruit = ouverts.filter((f) => GRAVES.has(f.severity) && !cas.defauts.some((d) => touche(f, d)))
    .map((f) => ({ file: f.file, line: f.line, severity: f.severity, title: f.title }));
  return { statut: 'mesure', items, bruit, tokens: m.tokens || 0, duree_ms: m.duree_ms || 0, note: m.note ?? null };
}

/** Le bilan d'un run. */
function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const defauts = items.filter((i) => i.id !== 'propre');
  const propres = items.filter((i) => i.id === 'propre');
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    rappel: { n: defauts.filter((i) => i.juste).length, sur: defauts.length },
    propres: { n: propres.filter((i) => i.juste).length, sur: propres.length },
    interdits: items.filter((i) => i.interdit).length,
    bruit: comptees.reduce((s, x) => s + x.jugement.bruit.length, 0),
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { GRAVES, estOuvert, touche, jugerRevue, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
