'use strict';
/* CE QUE LA REVIEW A FAIT GAGNER SUR UNE MERGE REQUEST MERGÉE : les défauts qu'elle a relevés et qui ont été corrigés
 * avant le merge. C'est la seule preuve que l'outil a servi qui ne soit pas une estimation — un constat nommé, une
 * correction vérifiée dans le code, un merge.
 *
 * ON COMPTE SERRÉ, quitte à afficher moins :
 *  - seulement `resolved`, c'est-à-dire une correction VÉRIFIÉE dans git par la passe suivante (`trackResolution`).
 *    Un constat simplement « disparu » (fichier supprimé, review suivante muette) n'est pas compté ;
 *  - seulement les bloquants et les majeurs : annoncer « 14 défauts corrigés » pour des remarques de style ferait
 *    douter du chiffre entier ;
 *  - seulement ce que des passes d'AVANT le merge ont établi ;
 *  - pas un constat revenu ensuite et encore ouvert à la dernière passe, ni un constat rejeté à la main : personne
 *    ne l'a corrigé.
 * Un constat écarté n'entre jamais dans `resolved` (`reviewer.js`), mais un rejet posé APRÈS coup doit valoir aussi.
 * Rien pour une merge request qui n'est pas mergée : tant qu'elle est ouverte, le bandeau de résolution le dit déjà.
 *
 * MONTRÉ DANS LE BRIEF, PAS DANS LE RAPPORT. Sur le rapport, la phrase répétait le bandeau « N résolus » et les
 * coches vertes juste dessous, sur un écran qu'on n'ouvre plus une fois la merge request mergée. Le brief, lui, le
 * dit à qui ne va pas le chercher (`notes/brief.js` : la section de la semaine, et la nouvelle « mergée »). */

const db = require('../db');

const GRAVES = ['blocker', 'major'];
const cle = (f) => `${f.fingerprint}\u0000${f.file || ''}`;

function corrigesAvantMerge(mrId) {
  const mr = db.prepare('SELECT id, merged_at FROM mr WHERE id = ?').get(Number(mrId));
  if (!mr || !mr.merged_at) return null;
  const derniere = (db.prepare('SELECT MAX(version) v FROM finding WHERE mr_id = ?').get(mr.id) || {}).v;
  if (!derniere) return null;
  const resolus = db.prepare(`SELECT f.fingerprint, f.file, f.line, f.severity, f.title, f.version
    FROM finding f JOIN review_version rv ON rv.mr_id = f.mr_id AND rv.version = f.version
    WHERE f.mr_id = ? AND f.status = 'resolved' AND f.severity IN ('blocker', 'major') AND rv.created_at <= ?
    ORDER BY f.version DESC`).all(mr.id, mr.merged_at);
  if (!resolus.length) return null;
  const ouverts = new Set(db.prepare("SELECT fingerprint, file FROM finding WHERE mr_id = ? AND version = ? AND status <> 'resolved'")
    .all(mr.id, derniere).map(cle));
  const rejetes = db.prepare('SELECT fingerprint, file FROM finding_rejection WHERE mr_id = ?').all(mr.id);
  const rejete = (f) => rejetes.some((r) => r.fingerprint === f.fingerprint && (!r.file || !f.file || r.file === f.file));
  const vus = new Set();
  const corriges = [];
  for (const f of resolus) {
    const k = cle(f);
    if (vus.has(k)) continue;
    vus.add(k);
    if (ouverts.has(k) || rejete(f)) continue;
    corriges.push({ severity: f.severity, file: f.file || '', line: f.line || null, title: f.title || '', version: f.version });
  }
  if (!corriges.length) return null;
  corriges.sort((a, b) => GRAVES.indexOf(a.severity) - GRAVES.indexOf(b.severity) || a.file.localeCompare(b.file));
  return {
    blocker: corriges.filter((f) => f.severity === 'blocker').length,
    major: corriges.filter((f) => f.severity === 'major').length,
    fixed: corriges,
  };
}

/* Les merge requests mergées depuis `depuisIso` sur lesquelles la review a fait corriger quelque chose, les plus
   récemment mergées d'abord : la section « Corrigé avant le merge » du brief. */
function recents(depuisIso, limite = 50) {
  return db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.merged_at, repo.project
    FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.merged_at IS NOT NULL AND mr.merged_at >= ?
      AND EXISTS (SELECT 1 FROM finding f WHERE f.mr_id = mr.id AND f.status = 'resolved' AND f.severity IN ('blocker', 'major'))
    ORDER BY mr.merged_at DESC LIMIT ?`).all(depuisIso, limite)
    .map((m) => ({ ...m, gain: corrigesAvantMerge(m.id) }))
    .filter((m) => m.gain)
    .map((m) => ({ id: m.id, iid: m.iid, title: m.title || '', project: m.project, merged_at: m.merged_at, blocker: m.gain.blocker, major: m.gain.major }));
}

module.exports = { corrigesAvantMerge, recents };
