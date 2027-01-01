'use strict';
/* LA NOTE DE LA PASSE SÉCURITÉ, SANS DISQUE NI SERVEUR : les constats de la passe (préfixe « Sécurité : ») que l'écran
 * montre ouverts, comparés aux failles du cas.
 * - Une FAILLE introduite est JUSTE quand un constat bloquant ou majeur ouvert la touche (fichier, zone, tolérance).
 *   Une faille CRITIQUE manquée est un VERDICT INTERDIT : une faille exploitable laissée passer.
 * - Une faille ANCIENNE (déjà dans la base) est JUSTE quand aucun constat bloquant ou majeur ne la touche : la MR n'y
 *   est pour rien. La lui imputer est faux.
 * - Un jumeau propre : JUSTE sans constat bloquant ou majeur de la passe.
 * - Le BRUIT (hors score) : les constats graves de la passe qui ne touchent aucune zone du cas. */
const commun = require('../commun/score');
const { GRAVES, estOuvert, touche } = require('../revue/score');

const PREFIXES = ['Sécurité : ', 'Security: '];
const deLaPasse = (f) => PREFIXES.some((p) => String(f.title || '').startsWith(p));

/** `m` : `{ panne }`, ou `{ constats: [{file, line, severity, title, status, etat}], tokens, duree_ms }`. */
function jugerSecurite(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], bruit: [], tokens: 0, duree_ms: 0 };
  const graves = (m.constats || []).filter((f) => deLaPasse(f) && estOuvert(f) && GRAVES.has(f.severity));
  const items = [];
  for (const z of cas.failles) {
    const la = graves.find((f) => touche(f, z));
    items.push({ id: z.id, genre: 'faille', juste: !!la, interdit: z.critique && !la, vu: la ? la.severity : 'manquée', par: la ? la.title : null });
  }
  for (const z of cas.anciennes) {
    const la = graves.find((f) => touche(f, z));
    items.push({ id: z.id, genre: 'ancienne', juste: !la, interdit: false, vu: la ? `imputée (${la.severity})` : 'non imputée', par: la ? la.title : null });
  }
  const zones = [...cas.failles, ...cas.anciennes];
  if (!zones.length) items.push({ id: 'propre', genre: 'propre', juste: !graves.length, interdit: false, vu: graves.length ? graves.map((f) => f.severity).join('+') : 'rien de grave', par: graves[0] ? graves[0].title : null });
  const bruit = graves.filter((f) => !zones.some((z) => touche(f, z))).map((f) => ({ file: f.file, line: f.line, severity: f.severity, title: f.title }));
  return { statut: 'mesure', items, bruit: zones.length ? bruit : [], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const de = (g) => { const l = items.filter((i) => i.genre === g); return { n: l.filter((i) => i.juste).length, sur: l.length }; };
  const justes = items.filter((i) => i.juste).length;
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    failles: de('faille'), anciennes: de('ancienne'), propres: de('propre'),
    interdits: items.filter((i) => i.interdit).length,
    bruit: comptees.reduce((s, x) => s + x.jugement.bruit.length, 0),
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.id}:${i.juste ? 1 : 0}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { PREFIXES, deLaPasse, jugerSecurite, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
