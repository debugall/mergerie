'use strict';
/* UNE MERGE REQUEST VIENT D'ÊTRE MERGÉE : la date posée une fois, et l'événement `mr.merged` émis une fois.
 *
 * Trois chemins y mènent : le rafraîchissement, qui voit une MR quitter la liste des ouvertes et apprend de la forge
 * qu'elle a été mergée (`notes/discover.js`), et les deux boutons « Merger » de Mergerie (le rapport d'une MR, la
 * cible d'une session), qui marquent la MR fermée sur-le-champ — le rafraîchissement ne la reverra donc jamais. Ils
 * passent tous ici : la date ne se pose que sur une ligne qui n'en a pas, et c'est cette transition qui émet.
 *
 * UN MERGE ANCIEN N'ÉMET RIEN : au-delà de 24 h (Mergerie éteint une semaine, un dépôt suivi pour la première fois,
 * un rattrapage), la date est posée sans événement — un déclencheur de pipeline ne doit pas partir en rafale sur
 * l'histoire. */
const db = require('../db');
const events = require('../core/events');

const FRAIS_MS = 24 * 3600 * 1000;

/** Pose la date de merge si elle manque ; émet `mr.merged` si elle vient d'être posée et que le merge est frais.
 *  Rend `false` quand rien n'est émis, sinon la promesse de l'émission (résolue une fois les abonnés servis) —
 *  qu'un appelant n'attend pas : le bus file les handlers, l'émetteur ne les attend jamais. */
function noterMerge(mrId, mergedAt = null, { maintenant = Date.now() } = {}) {
  const quand = mergedAt || new Date(maintenant).toISOString();
  const r = db.prepare('UPDATE mr SET merged_at = ? WHERE id = ? AND merged_at IS NULL').run(quand, Number(mrId));
  if (!r.changes) return false;
  const age = maintenant - Date.parse(quand);
  if (!(age <= FRAIS_MS)) return false;
  const mr = db.prepare(`SELECT m.id, m.iid, m.title, m.target_branch, m.source_branch, m.merge_commit_sha, m.squash_commit_sha, r.project
    FROM mr m LEFT JOIN repo r ON r.id = m.repo_id WHERE m.id = ?`).get(Number(mrId));
  if (!mr) return false;
  return events.emit('mr.merged', {
    mr_id: mr.id, iid: mr.iid, project: mr.project || '', title: mr.title || '',
    target_branch: mr.target_branch || '', source_branch: mr.source_branch || '',
    merge_commit_sha: mr.merge_commit_sha || mr.squash_commit_sha || null,
  }).catch(() => {});
}

module.exports = { noterMerge, FRAIS_MS };
