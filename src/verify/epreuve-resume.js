'use strict';
/* LE RÉSUMÉ DE L'ÉPREUVE POUR L'EN-TÊTE DE DÉCISION — une requête pour tout un lot de merge requests, jamais une par
   carte. À part de `epreuve.js` : `review/decision.js` le lit, et il ne doit rien tirer de l'orchestration. Une épreuve
   périmée (un commit est arrivé depuis), non terminée ou sans rien de compté ne rend rien. */
const db = require('../db');

/**
 * @param {number[]|null} mrIds  `null` : toutes
 * @param {Record<number, string|null>} shaParMr  le SHA courant de chaque MR
 * @returns {Map<number, { probe: number, detected: number, total: number, verifier: string }>}
 */
function resumeParMr(mrIds, shaParMr) {
  const out = new Map();
  const ids = Array.isArray(mrIds) ? mrIds.map(Number).filter(Boolean) : null;
  if (ids && !ids.length) return out;
  const filtre = ids ? `AND p.mr_id IN (${ids.map(() => '?').join(',')})` : '';
  const derniers = db.prepare(`SELECT p.id, p.mr_id, p.head_sha, p.status, p.verifier_name, p.repo_id FROM verifier_probe p
    WHERE p.id = (SELECT MAX(p2.id) FROM verifier_probe p2 WHERE p2.mr_id = p.mr_id AND p2.status = 'done') ${filtre}`).all(...(ids || []));
  if (!derniers.length) return out;
  const items = db.prepare(`SELECT probe_id, outcome, file, line_key FROM verifier_probe_item
    WHERE probe_id IN (${derniers.map(() => '?').join(',')}) AND outcome IN ('detected','undetected')`).all(...derniers.map((p) => p.id));
  const parProbe = new Map();
  for (const it of items) {
    if (!parProbe.has(it.probe_id)) parProbe.set(it.probe_id, []);
    parProbe.get(it.probe_id).push(it);
  }
  const repos = [...new Set(derniers.map((p) => p.repo_id))];
  const ecartees = new Set(db.prepare(`SELECT repo_id, file, line_key FROM verifier_probe_dismissal
    WHERE repo_id IN (${repos.map(() => '?').join(',')})`).all(...repos)
    .map((d) => `${d.repo_id}\u0000${d.file}\u0000${d.line_key}`));
  for (const p of derniers) {
    const courant = shaParMr && shaParMr[p.mr_id];
    if (courant && courant !== p.head_sha) continue;
    let detected = 0;
    let total = 0;
    for (const it of parProbe.get(p.id) || []) {
      if (it.outcome === 'detected') { detected += 1; total += 1; } else if (!ecartees.has(`${p.repo_id}\u0000${it.file}\u0000${it.line_key}`)) total += 1;
    }
    if (total) out.set(p.mr_id, { probe: p.id, detected, total, verifier: p.verifier_name || '' });
  }
  return out;
}

module.exports = { resumeParMr };
