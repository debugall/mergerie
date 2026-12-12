'use strict';
/* REPRENDRE UNE SESSION APRÈS LE MERGE DE SA MERGE REQUEST.
 *
 * Une MR mergée n'est pas toujours la fin : un retour de recette, un oubli, et il faut repasser
 * dessus. Ouvrir une session neuve ferait redécouvrir le code à un agent qui l'a écrit. Ici,
 * la MÊME session d'agent reprend (même handle, même clone), sur une NOUVELLE branche de travail
 * créée depuis la branche où l'on a mergé, à jour — elle contient donc le merge. Puis le cycle
 * habituel : commit, push, nouvelle MR. La MR mergée n'est pas oubliée : elle passe dans
 * `mr_history`, et la ligne du projet la montre encore.
 *
 * DEUX TEMPS. La route vérifie ce qui se vérifie sans réseau (projet mergé, nom de branche),
 * puis le job, avant de toucher à la moindre ligne, regarde chaque dépôt distant : une branche
 * qui y existe déjà sous ce nom n'est JAMAIS reprise — `recreate_branch` la réécrirait, puis la
 * pousserait en force par-dessus le travail de quelqu'un. Un refus laisse tout en l'état.
 */
const db = require('../db');
const git = require('../git/git');
const { getConfig } = require('../data/config');
const { brancheValide } = require('./localgit');
const { t } = require('../core/i18n');

function historique(tg) {
  try { const h = JSON.parse(tg.mr_history || '[]'); return Array.isArray(h) ? h : []; } catch { return []; }
}

/* Les projets à reprendre : ceux demandés (tous les mergés sans liste), mergés et pas en cours. */
function ciblesAReprendre(taskId, targetIds, branche) {
  const nom = String(branche || '').trim();
  if (!brancheValide(nom)) throw new Error(t('err.apres-merge.branche-invalide', { branch: nom }));
  const toutes = db.prepare(`SELECT tt.*, repo.project AS project FROM task_target tt
    JOIN repo ON repo.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id`).all(Number(taskId));
  const voulues = Array.isArray(targetIds) && targetIds.length ? targetIds.map(Number) : null;
  const cibles = toutes.filter((tg) => tg.mr_merged && tg.status !== 'running' && (!voulues || voulues.includes(tg.id)));
  if (!cibles.length) { const e = new Error(t('err.apres-merge.rien')); e.code = 'BUSY'; throw e; }
  const meme = cibles.find((tg) => tg.branch === nom);
  if (meme) throw new Error(t('err.apres-merge.meme-branche', { branch: nom, project: meme.project }));
  return { nom, cibles };
}

/* Dans le job : contrôle de TOUS les dépôts d'abord, puis bascule de chaque ligne sur la nouvelle branche. */
async function basculer(taskId, targetIds, branche, onLog = () => {}) {
  const { nom, cibles } = ciblesAReprendre(taskId, targetIds, branche);
  const cfg = getConfig();
  const plan = [];
  for (const tg of cibles) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
    if (!repo) throw new Error(t('err.depot-introuvable'));
    const cwd = await git.ensureRepo(cfg, repo, onLog);
    if (await git.refExists(cwd, `origin/${nom}`)) throw new Error(t('err.apres-merge.branche-existe', { branch: nom, project: repo.project }));
    const base = tg.mr_target || tg.base_branch || await git.defaultBranch(cwd);
    if (!await git.refExists(cwd, `origin/${base}`)) throw new Error(t('err.apres-merge.base-absente', { base, project: repo.project }));
    plan.push({ tg, base });
  }
  const now = new Date().toISOString();
  const maj = db.prepare(`UPDATE task_target SET mr_history = ?, branch = ?, base_branch = ?, mr_iid = NULL, mr_url = NULL,
      mr_target = NULL, mr_merged = 0, mr_conflicts = 0, push_command = NULL, recreate_branch = 1, force_push = 0,
      retarget_mr = 0, updated_at = ? WHERE id = ?`);
  for (const { tg, base } of plan) {
    const h = historique(tg);
    h.push({ iid: tg.mr_iid || null, url: tg.mr_url || null, branch: tg.branch, target: base, merged_at: tg.updated_at || now });
    maj.run(JSON.stringify(h), nom, base, now, tg.id);
    onLog(t('log.task.apres-merge', { project: tg.project, iid: tg.mr_iid || '?', branch: nom, base }));
  }
  return plan.map((p) => p.tg.id);
}

module.exports = { ciblesAReprendre, basculer };
