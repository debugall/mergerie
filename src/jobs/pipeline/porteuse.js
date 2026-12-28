'use strict';
/* LA SESSION PORTEUSE : Tests et Diagnostic travaillent par une session de codage. Sans Codage en amont — un
   pipeline parti de la merge request d'un autre, ou de dépôts avec une branche chacun —, le nœud en ouvre une
   lui-même sur le périmètre reçu : une session ordinaire, visible dans Dev IA, posée sur les branches telles
   qu'elles sont (aucune passe de codage, aucun prompt), au commit où chacune se trouve sur la forge.
   Une par lancement : Tests et Diagnostic d'un même lancement partagent la même.
   — La règle d'écriture, la même pour les deux nœuds : dès qu'un dépôt de tests SÉPARÉ est renseigné (celui du
     vérificateur, sinon le réglage commun), les branches du périmètre sont en lecture seule. Sans dépôt de tests
     renseigné, les tests vivent dans ces branches : le nœud y écrit, commite et pousse. */
const { execFileSync } = require('node:child_process');
const db = require('../../db');
const git = require('../../git/git');
const { getConfig } = require('../../data/config');
const { t } = require('../../core/i18n');
const tasks = require('../../agent/tasks');
const { champsDeSession } = require('../../session/champs');
const scenario = require('../chaine-scenario');
const depots = require('./depots');
const { cliDe } = require('./cli-noeud');

const MARQUE = 'pipeline-porteuse';
const estPorteuse = (task) => !!task && task.triggered_by === MARQUE;

/* Le commit d'une branche sur la forge, lu dans le clone de Mergerie après un fetch. */
async function shaDe(repo, branche) {
  const cwd = await git.ensureRepo(getConfig(), repo);
  if (!await git.refExists(cwd, `origin/${branche}`)) throw new Error(t('pl.err.porteuse-branche', { branche, depot: repo.project }));
  return String(execFileSync('git', git.argsDurcis(['rev-parse', `origin/${branche}^{commit}`]), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: git.envGit() })).trim();
}

/* La session porteuse du lancement : celle qu'il a déjà, remise sur les commits actuels, ou une nouvelle. */
async function obtenir(ctx, perimetre, { ticket } = {}) {
  const elements = (perimetre || []).filter((p) => p && p.repo_id);
  if (!elements.length) throw new Error(t('pl.err.porteuse-sans-perimetre'));
  const lignes = [];
  for (const p of elements) {
    const repo = depots.depot(p.repo_id);
    if (!repo) throw new Error(t('pl.err.depot-inconnu', { depot: String(p.repo_id) }));
    if (!p.head) throw new Error(t('pl.err.branche-requise', { depot: repo.project }));
    lignes.push({ repo, base: p.base || null, head: p.head, sha: await shaDe(repo, p.head) });
  }
  const existante = db.prepare('SELECT id FROM task WHERE pipeline_run_id = ? AND triggered_by = ? ORDER BY id LIMIT 1').get(ctx.run.id, MARQUE);
  if (existante) {
    /* Le développeur a pu pousser depuis : la session suit la forge, sauf là où elle porte ses propres commits
       (les tests qu'elle a écrits dans la branche, pas encore sur la forge). */
    for (const l of lignes) {
      const tg = db.prepare('SELECT id, commit_sha, status FROM task_target WHERE task_id = ? AND repo_id = ?').get(existante.id, l.repo.id);
      if (tg && tg.status === 'pushed' && tg.commit_sha !== l.sha) db.prepare('UPDATE task_target SET commit_sha = ? WHERE id = ?').run(l.sha, tg.id);
    }
    return existante.id;
  }
  const libelle = `${ctx.run.pipeline_name} · ${ctx.noeud.nom || ctx.cle}`.slice(0, 120);
  const champs = champsDeSession({
    kind: 'code', label: libelle, auto_push: 1,
    prompt: t('pl.porteuse.prompt', { branches: lignes.map((l) => `${l.repo.project} · ${l.head}`).join(', ') }),
    targets: lignes.map((l) => ({ repo_id: l.repo.id, branch: l.head, base_branch: l.base || '' })),
  });
  // Une porteuse par lancement, partagée par Tests et Diagnostic : elle prend le CLI par défaut du PIPELINE.
  const cli = cliDe(ctx, {});
  if (cli) { champs.cliId = cli.cli_id; champs.cliName = cli.cli_name; }
  champs.triggeredBy = MARQUE;
  const taskId = tasks.creerTask(champs);
  const now = new Date().toISOString();
  // Ni chaîne câblée ni convergence : c'est le pipeline qui la pilote. Elle naît « poussée » : le code est déjà là.
  db.prepare("UPDATE task SET verify_chain = NULL, verify_chain_skill = NULL, verify_chain_scenario = NULL, converge_after = 0, jira_key = ?, status = 'pushed', updated_at = ? WHERE id = ?")
    .run(ticket && ticket.key ? ticket.key : null, now, taskId);
  for (const l of lignes) {
    db.prepare("UPDATE task_target SET status = 'pushed', commit_sha = ?, base_branch = COALESCE(?, base_branch), updated_at = ? WHERE task_id = ? AND repo_id = ?")
      .run(l.sha, l.base, now, taskId, l.repo.id);
  }
  ctx.marquerObjet('task', taskId);
  ctx.journal(t('pl.log.porteuse', { id: taskId }));
  return taskId;
}

/* Des dépôts de tests séparés sont-ils renseignés pour ces vérificateurs ? Alors les branches de la session
   porteuse ne sont pas touchées. */
function lectureSeule(taskId, verifierIds) {
  const session = db.prepare('SELECT repo_id FROM task_target WHERE task_id = ?').all(Number(taskId)).map((x) => x.repo_id);
  const r = scenario.depotsTestsDe([...new Set((verifierIds || []).map(Number).filter(Boolean))], session);
  return !r.erreur && r.depots.length > 0;
}

module.exports = { MARQUE, estPorteuse, obtenir, lectureSeule };
