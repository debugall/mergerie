'use strict';
/* LES MERGE REQUESTS D'UNE SESSION — sous la couche HTTP. La logique d'ouverture vivait dans la route
   `POST /api/tasks/:id/mrs` ; elle est descendue ici pour que la route et le nœud Codage d'un pipeline
   appellent la même fonction, qui gagne l'option brouillon. Sans `draft`, elle fait exactement ce que la
   route faisait. */
const db = require('../db');
const forge = require('../forge');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');

// MR effectivement rattachée à un projet de session : celle créée par l'app, sinon
// une MR ouverte déjà connue sur la même branche.
function effectiveMr(tg) {
  if (!tg) return null;
  if (tg.mr_iid) return { iid: tg.mr_iid, fromApp: true };
  const found = db.prepare(`SELECT iid FROM mr
    WHERE repo_id = ? AND source_branch = ? AND (closed_seen IS NULL OR closed_seen = 0)
    LIMIT 1`).get(tg.repo_id, tg.branch);
  return found ? { iid: found.iid, fromApp: false } : null;
}

/* Mémorise les options choisies à la création. Indispensable pour GitHub, dont l'API de
   création ne sait pas les exprimer : c'est ici qu'on retrouve l'intention au merge. */
function rememberMergeOpts(repoId, iid, squash, removeSourceBranch) {
  db.prepare('UPDATE mr SET squash = ?, remove_source_branch = ? WHERE repo_id = ? AND iid = ?')
    .run(squash ? 1 : 0, removeSourceBranch ? 1 : 0, repoId, iid);
}

/* Les projets d'une session tels que la forge les voit : la ligne, le projet et la forge du dépôt. */
function ciblesDe(taskId) {
  return db.prepare(`SELECT tt.*, repo.project AS project, repo.forge AS forge
    FROM task_target tt JOIN repo ON repo.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id`).all(Number(taskId));
}

/* Créer la MR de tous les projets poussés qui n'en ont pas encore. Le titre n'est pas demandé
   projet par projet : chacun reprend la règle du cas unitaire (message de commit, sinon nom de
   branche). Un échec sur un projet n'empêche pas les autres — le bilan dit lesquels. */
async function ouvrirMrsDeSession(taskId, { squash = false, removeSourceBranch = false, draft = false } = {}) {
  const t2 = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(taskId));
  if (!t2) throw new Error(t('err.session-introuvable'));
  const cfg = getConfig();
  const cibles = ciblesDe(t2.id).filter((tg) => tg.status === 'pushed' && !effectiveMr(tg));
  if (!cibles.length) throw new Error(t('err.aucune-mr-a-creer'));
  const created = []; const failed = [];
  for (const tg of cibles) {
    try {
      const title = t2.commit_message || tg.branch;
      let target = tg.base_branch;
      if (!target) { const b = await forge.clientFor(tg).listBranches(cfg, tg.project); target = b.default || 'main'; }
      const mr = await forge.clientFor(tg).createMergeRequest(cfg, tg.project, {
        source_branch: tg.branch, target_branch: target, title, squash, removeSourceBranch, ...(draft ? { draft: true } : {}),
      });
      db.prepare('UPDATE task_target SET mr_iid = ?, mr_url = ?, mr_target = ?, mr_merged = 0, updated_at = ? WHERE id = ?')
        .run(mr.iid, mr.web_url, target, new Date().toISOString(), tg.id);
      rememberMergeOpts(tg.repo_id, mr.iid, squash, removeSourceBranch);
      created.push({ project: tg.project, iid: mr.iid, url: mr.web_url });
    } catch (e) {
      failed.push({ project: tg.project, error: e.message });
    }
  }
  return { created, failed };
}

/* LA BRANCHE DE DÉPART A CHANGÉ, LA MERGE REQUEST SUIT. Appelé après chaque push d'un projet : seul celui dont la
   branche a été recréée depuis une nouvelle base (`retarget_mr`) a quelque chose à faire. Sa MR, ouverte vers
   l'ancienne, change de cible — sans quoi elle montrait la nouvelle base entière comme diff. Un refus de la forge
   (MR fermée, branche cible protégée) est dit dans le journal sans faire échouer le push, qui, lui, a eu lieu. */
async function recibleMr(targetId, onLog = () => {}) {
  const tg = db.prepare(`SELECT tt.*, repo.project AS project, repo.forge AS forge
    FROM task_target tt JOIN repo ON repo.id = tt.repo_id WHERE tt.id = ?`).get(Number(targetId));
  if (!tg || !tg.retarget_mr) return null;
  db.prepare('UPDATE task_target SET retarget_mr = 0 WHERE id = ?').run(tg.id);
  const mr = tg.mr_merged ? null : effectiveMr(tg);
  if (!mr || !tg.base_branch || tg.mr_target === tg.base_branch) return null;
  try {
    const maj = await forge.clientFor(tg).retargetMergeRequest(getConfig(), tg.project, mr.iid, tg.base_branch);
    db.prepare('UPDATE task_target SET mr_iid = ?, mr_url = COALESCE(mr_url, ?), mr_target = ?, updated_at = ? WHERE id = ?')
      .run(mr.iid, (maj && maj.web_url) || null, tg.base_branch, new Date().toISOString(), tg.id);
    db.prepare('UPDATE mr SET target_branch = ? WHERE repo_id = ? AND iid = ?').run(tg.base_branch, tg.repo_id, mr.iid);
    onLog(t('log.task.mr-retarget', { iid: mr.iid, base: tg.base_branch }));
    return mr.iid;
  } catch (e) {
    onLog(t('log.task.mr-retarget-failed', { iid: mr.iid, base: tg.base_branch, error: e.message }));
    return null;
  }
}

module.exports = { effectiveMr, rememberMergeOpts, ouvrirMrsDeSession, ciblesDe, recibleMr };
