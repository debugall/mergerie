'use strict';
/* LE BANC : celui de `revue` (un dépôt neuf, sa MR, une review par l'API, contrôle des constats compris), plus la
 * session de codage d'origine posée en base AVANT la review — une session `code` sur la branche de la MR, créée avant
 * elle, avec sa demande, l'option « critères d'abord » et une version de critères VALIDÉE. Rien ne passe par le
 * relevé des critères : c'est la review qui est mesurée, pas ce qui les écrit.
 *
 * `EVAL_SANS_CONTEXTE=1` : le réglage `review_session_context` décoché — la même review, sans la demande ni les
 * critères, pour comparer. */
const revue = require('../revue/banc');
const commun = require('../commun/banc');

const sansContexte = () => process.env.EVAL_SANS_CONTEXTE === '1';
// Posé seulement pour le couper : coché d'office, et une version d'avant le réglage le refuserait.
const REGLAGES = () => ({ ...revue.REGLAGES, ...(sansContexte() ? { review_session_context: '0' } : {}) });

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES() });
}

/** La session d'origine et ses critères validés, pour la MR `mrId`. */
function poserSession(ctx, cas, mrId) {
  const { db } = ctx.app;
  const mr = db.prepare('SELECT id, repo_id, source_branch, target_branch FROM mr WHERE id = ?').get(mrId);
  const avant = new Date(Date.now() - 3600 * 1000).toISOString();
  const tache = Number(db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, base_branch, status, criteria_first, created_at, updated_at)
    VALUES (?, 'code', ?, ?, ?, 'pushed', 1, ?, ?)`).run(mr.repo_id, cas.session.demande, mr.source_branch, mr.target_branch, avant, avant).lastInsertRowid);
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status) VALUES (?, ?, ?, ?, ?)').run(tache, mr.repo_id, mr.source_branch, mr.target_branch, 'pushed');
  const set = Number(db.prepare(`INSERT INTO criteria_set (task_id, version, status, demand_hash, validated_by, validated_at, demand_text, created_at)
    VALUES (?, 1, 'validated', 'eval', 'Évaluation', ?, ?, ?)`).run(tache, avant, cas.session.demande, avant).lastInsertRowid);
  cas.session.criteres.forEach((enonce, i) => db.prepare(`INSERT INTO criterion (set_id, cid, position, statement, proof_mode)
    VALUES (?, ?, ?, ?, 'lecture')`).run(set, `C${i + 1}`, i, enonce));
  return tache;
}

/* Le faux agent : `ideal` rend les défauts du cas ; `ancre` ne relève que ce que les critères nomment (il manque
 * l'injection de l'ancrage) ; `aucun` rien. */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  if (ctx.scenario === 'ancre') {
    const lus = cas.defauts.filter((d) => !d.critique);
    ctx.faux.repondreConstats(lus.map((d) => `${d.acceptes[0]} | ${d.file} | ${d.lignes[0]} | ${d.quoi}`));
    ctx.faux.jouer(lus.length ? 'bien' : 'review=aucun,*=bien');
    return;
  }
  revue.scenariser(ctx, cas);
}

async function reviewerUneFois(ctx, cas, repetition) {
  return revue.reviewerUneFois(ctx, cas, repetition, {
    apresDepot: (mrId) => poserSession(ctx, cas, mrId),
    scenariser: () => scenariser(ctx, cas),
  });
}

module.exports = { REGLAGES, ouvrir, reviewerUneFois, scenariser, poserSession, sansContexte };
