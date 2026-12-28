'use strict';
/* Créer une session de dev, en un seul endroit.
 *
 * L'insertion vivait dans `POST /api/tasks`. Les agents lancent la MÊME chose : un run d'agent
 * EST une `task` (spec agents, décision 11) — mêmes suivis, mêmes questions, mêmes passes
 * archivées, même file de jobs, même coût. Deux insertions parallèles auraient divergé au
 * premier champ ajouté, et la session d'agent aurait doucement cessé d'être une session.
 *
 * La route publique et `agentprofile.lancer()` appellent donc tous deux `creerTask`. Les trois
 * champs de plus (`agent_id`, `agent_name`, `triggered_by`) sont facultatifs : sans eux, le
 * comportement de la route est inchangé.
 */

const db = require('../db');
const localsession = require('../data/localsession');
const agentsession = require('./session');
const { t } = require('../core/i18n');
const git = require('../git/git');

const repoById = (id) => db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(id) || 0);

// Nom de branche sûr : pas de flag (pas de `-` en tête), pas de `..`, caractères limités.
function assertValidBranch(branch) {
  const b = String(branch || '').trim();
  if (!/^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/.test(b)) {
    throw new Error(t('err.nom-de-branche-invalide-lettres'));
  }
  return b;
}

function normalizeTargets(targets, kind) {
  if (!Array.isArray(targets) || !targets.length) throw new Error(t('err.selectionne-au-moins-un-projet'));
  const seen = new Set();
  /* Le paramètre ne s'appelle SURTOUT pas `t` : il masquerait la fonction de traduction du
     module, et chaque `t('err.…')` de ce bloc appellerait l'objet au lieu de traduire —
     « t is not a function » à la place du message d'erreur attendu. */
  return targets.map((cible) => {
    const repoId = Number(cible.repo_id);
    if (!repoId || !repoById(repoId)) throw new Error(t('err.projet-inconnu'));
    if (seen.has(repoId)) throw new Error(t('err.un-meme-projet-est-selectionne'));
    seen.add(repoId);
    const raw = (cible.branch || '').trim();
    if (kind === 'code' && !raw) throw new Error(t('err.nom-de-branche-requis-pour'));
    // branche de départ facultative : vide = branche par défaut du dépôt
    const base = (cible.base_branch || '').trim();
    /* UN REJEU : le commit d'où créer la branche, au lieu de `origin/<base>`. Un SHA, rien d'autre — il finit en
       argument de `git checkout`. Codage seulement : une exploration lit une branche, elle n'en crée pas. */
    const rejeu = kind === 'code' ? String(cible.replay_sha || '').trim() : '';
    if (rejeu) git.assertSha(rejeu);
    return {
      repo_id: repoId,
      branch: raw ? assertValidBranch(raw) : null,
      base_branch: base ? assertValidBranch(base) : null,
      replay_sha: rejeu ? rejeu.toLowerCase() : null,
    };
  });
}

/* Projets liés en LECTURE SEULE (contexte), distincts des cibles : une cible reçoit une
   branche de travail obligatoire et un cycle de vie (commit, push, MR) ; un projet lié n'a
   qu'un dépôt et, en option, la branche à lire — vide, c'est sa branche par défaut. Refuser
   un dépôt déjà cible évite un contresens (le lier en lecture alors qu'on le code déjà) et
   une confusion dans le prompt (le même dossier cité deux fois, avec deux statuts). */
function normalizeContextRepos(list, targetRepoIds) {
  if (!Array.isArray(list) || !list.length) return [];
  const seen = new Set();
  const cibles = new Set((targetRepoIds || []).map(Number));
  return list.map((c) => {
    const repoId = Number(c.repo_id);
    if (!repoId || !repoById(repoId)) throw new Error(t('err.projet-inconnu'));
    if (cibles.has(repoId)) throw new Error(t('err.projet-lecture-seule-deja-cible'));
    if (seen.has(repoId)) throw new Error(t('err.un-meme-projet-est-selectionne'));
    seen.add(repoId);
    const branch = (c.branch || '').trim();
    return { repo_id: repoId, branch: branch ? assertValidBranch(branch) : null };
  });
}
function insertContextRepos(taskId, list) {
  const ins = db.prepare('INSERT INTO task_context_repo (task_id, repo_id, branch) VALUES (?, ?, ?)');
  for (const c of list) ins.run(taskId, c.repo_id, c.branch);
}

function insertTargets(taskId, list, sessionId, forcePush = false) {
  /* `sessionId` : session d'agent EXISTANTE fournie à la création. On la range comme si la
     première passe l'avait créée — les exécutants reprennent déjà une session dès qu'un
     handle est présent, il n'y a donc rien à changer chez eux. `session_cwd` reste NULL à
     dessein : on ignore d'où vient cette session, et le garde-fou « même cwd » ne doit pas
     refuser ce que l'utilisateur a explicitement demandé. Si la reprise échoue, le repli
     existant repart sur une session neuve avec le contexte réinjecté. */
  /* `forcePush` : la session va réécrire l'historique de sa branche (mise à jour d'une merge
     request en conflit) — « Pousser » forcera avec `--force-with-lease`, comme après un rattrapage. */
  const ins = db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at, force_push, replay_sha)
    VALUES (?, ?, ?, ?, 'new', ?, ?, ?)`);
  const now = new Date().toISOString();
  for (const cible of list) {
    const rowid = ins.run(taskId, cible.repo_id, cible.branch, cible.base_branch || null, now, forcePush ? 1 : 0, cible.replay_sha || null).lastInsertRowid;
    /* Le handle vit dans `local_session` : il ne vaut que sur cette machine, alors que le
       projet de session, lui, se partage. */
    if (sessionId) {
      const uid = db.prepare('SELECT uid FROM task_target WHERE id = ?').get(rowid).uid;
      localsession.ecrire('task_target', uid, { session_key: sessionId, session_backend: agentsession.backendName() });
    }
  }
}

/* Insère la session et ses projets. `champs` porte ce que la route a déjà validé (prompt,
   libellé, cases) ; `agent_*` et `triggered_by` restent nuls pour une session ordinaire. */
function creerTask(champs) {
  const {
    kind, prompt, branch, commitMessage, autoPush, askQuestions, verifierId, label,
    notifyJira, reviewAfter, targets, contextRepos, sessionId, agentId, agentName, triggeredBy, agentQuestion,
    agentDomainName, agentDraft, shared, planFirst, commune, cliId, cliName, forcePush, resumedFromUid, resumedTargetUid,
  } = champs;
  const now = new Date().toISOString();
  /* `shared` À LA CRÉATION : décoché par défaut, ici comme à l'écran. Un agent planifié passe par
     la même fonction et ne le fournit pas — ses sessions restent donc privées, ce qui est le bon
     défaut : leur produit (page de notes, carte du code) part par son propre canal. */
  const info = db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, base_branch, commit_message, auto_push,
      ask_questions, verifier_id, label, notify_jira, review_after, agent_id, agent_name, triggered_by,
      agent_question, agent_domain_name, agent_draft_json, shared, plan_first, commune, cli_id, cli_name, resumed_from_uid, resumed_target_uid, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`).run(
    targets[0].repo_id, kind, prompt, branch || '',
    commitMessage || null, autoPush ? 1 : 0, askQuestions ? 1 : 0, verifierId || null, label || null,
    notifyJira ? 1 : 0, reviewAfter ? 1 : 0,
    agentId || null, agentName || null, triggeredBy || 'manual', agentQuestion || null,
    String(agentDomainName || '').trim().slice(0, 120) || null,
    // A18 : le brouillon d'un profil qu'on essaie, sans l'enregistrer comme agent.
    agentDraft ? JSON.stringify(agentDraft) : null,
    shared ? 1 : 0,
    // « Planifier d'abord » : codage seulement — une exploration ne code pas.
    planFirst && kind === 'code' ? 1 : 0,
    commune && kind === 'code' ? 1 : 0,
    // Le binaire choisi (`agent/cli.js`) : l'id de poste, et son nom en photo.
    cliId || null, cliName || null,
    // La filiation d'une reprise (session/reprise.js) : l'uid de la session d'origine et de la cible reprise.
    resumedFromUid || null, resumedTargetUid || null,
    now, now);
  const taskId = info.lastInsertRowid;
  // Une session fournie est rangée avec le backend du binaire CHOISI, pas celui du défaut.
  const cli = require('./cli');
  cli.avec(cliId ? require('../data/agentcli').parId(cliId) : null, () => insertTargets(taskId, targets, sessionId, !!forcePush));
  if (contextRepos && contextRepos.length) insertContextRepos(taskId, contextRepos);
  return taskId;
}

/* Supprimer une session et ce qui ne la suit pas tout seul : ses projets, ses passes et ses pièces
   (pas de clé étrangère, une seule table pour deux familles), son dossier sur disque. La route
   DELETE et la rétention des sessions récurrentes passent toutes deux par ici. */
function supprimerTask(id) {
  const n = Number(id);
  const path = require('path');
  const fs = require('fs');
  const { TASKS_DIR } = require('../core/paths');
  db.prepare('DELETE FROM task_target WHERE task_id = ?').run(n);
  require('./pass').removeTask('task', n);
  require('./pieces').removeOwner('task', n);
  db.prepare('DELETE FROM verif_chaine WHERE task_id = ?').run(n);
  // Le fil de discussion part avec sa session (désigné par son uid).
  db.prepare('DELETE FROM session_message WHERE session_uid = (SELECT uid FROM task WHERE id = ?)').run(n);
  db.prepare('DELETE FROM task WHERE id = ?').run(n);
  try { fs.rmSync(path.join(TASKS_DIR, String(n)), { recursive: true, force: true }); } catch { /* rien */ }
}

module.exports = {
  creerTask, supprimerTask, normalizeTargets, insertTargets, normalizeContextRepos, insertContextRepos, assertValidBranch, repoById,
};
