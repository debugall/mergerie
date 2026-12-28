'use strict';
/* LA BRANCHE D'UNE SESSION EN RETARD SUR SA BRANCHE DE DÉPART.
 *
 * Une session poussée reste des jours en attente de relecture pendant que sa branche de départ avance : la carte doit
 * le dire, et offrir de récupérer ce qui est arrivé. Deux temps, comme la chaîne de validation (`jobs/chaine-rattrapage`) :
 *
 * — MESURER, pendant la découverte (`notes/discover.js`) : `rattrapage.verifier` rejoue le merge en mémoire dans le clone
 *   partagé, sans rien toucher. Le nombre de commits à récupérer et « en conflit ou non » sont écrits sur la ligne du
 *   projet (`base_behind`, `base_behind_conflict`). Plafonné par tour, les lignes mesurées il y a le plus longtemps
 *   d'abord. Seulement les projets POUSSÉS : la mesure compare ce qui est sur la forge.
 * — RÉCUPÉRER, à la demande (action `merge-base` du job de session) : un MERGE de la base dans la branche, commité et
 *   poussé SANS forçage — l'historique de la branche n'est pas réécrit, contrairement à « Mettre à jour avec … » (un
 *   rebase, gardé pour une MR en conflit ou un push refusé). En conflit, c'est l'agent de la session qui fait le merge,
 *   en suivi ; Mergerie pousse après sa passe. */
const db = require('../db');
const git = require('../git/git');
const rattrapage = require('../git/rattrapage');
const gitmerge = require('../git/gitmerge');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');

const MAX_PAR_TOUR = 10;
const maintenant = () => new Date().toISOString();

async function baseDe(cfg, tg) {
  if (tg.base_branch) return tg.base_branch;
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
  return repo ? git.defaultBranch(await git.ensureRepo(cfg, repo)) : null;
}
const ecrire = (id, retard, conflit) => db.prepare('UPDATE task_target SET base_behind = ?, base_behind_conflict = ?, base_behind_at = ? WHERE id = ?')
  .run(retard, conflit, maintenant(), id);

/* Les projets à mesurer ce tour-ci : poussés, non mergés, d'une session de codage visible, dans un dépôt suivi. */
function aMesurer(max = MAX_PAR_TOUR) {
  return db.prepare(`SELECT tt.id, tt.repo_id, tt.branch, tt.base_branch FROM task_target tt
      JOIN task ON task.id = tt.task_id JOIN repo ON repo.id = tt.repo_id
      WHERE tt.status = 'pushed' AND tt.branch IS NOT NULL AND tt.branch <> ''
        AND (tt.mr_merged IS NULL OR tt.mr_merged = 0)
        AND task.kind = 'code' AND COALESCE(task.hidden, 0) = 0 AND repo.enabled = 1
      ORDER BY (tt.base_behind_at IS NOT NULL), tt.base_behind_at, tt.updated_at DESC LIMIT ?`).all(max);
}

/** Un tour de mesure. Rend `{ mesures, enRetard }`. Un dépôt injoignable ou une branche disparue : pas de mesure. */
async function mesurerTour(cfg = getConfig(), { max = MAX_PAR_TOUR } = {}) {
  let mesures = 0; let enRetard = 0;
  for (const tg of aMesurer(max)) {
    try {
      const base = await baseDe(cfg, tg);
      if (!base || base === tg.branch) { ecrire(tg.id, 0, 0); continue; }
      const v = await rattrapage.verifier(cfg, { repo_id: tg.repo_id, source: base, target: tg.branch });
      const retard = v.etat === 'a_jour' ? 0 : v.commits;
      ecrire(tg.id, retard, v.etat === 'conflit' || v.etat === 'sans_ancetre' ? 1 : 0);
      mesures += 1;
      if (retard) enRetard += 1;
    } catch {
      // Rien de mesuré : la date avance quand même, pour que cette ligne ne bloque pas le tour des autres.
      db.prepare('UPDATE task_target SET base_behind_at = ? WHERE id = ?').run(maintenant(), tg.id);
    }
  }
  return { mesures, enRetard };
}

/* La consigne de l'agent quand le merge est en conflit. Première ligne : le sujet du commit. */
function consigne(tg, projet, base, fichiers) {
  return [
    t('task.chaine.maj.subject', { base }),
    '',
    t('task.base.merge.intro', { base }),
    '',
    t('task.chaine.maj.project', { project: projet, branch: tg.branch, base, files: (fichiers || []).join(', ') || '—' }),
    '',
    t('task.chaine.maj.steps'),
  ].join('\n');
}

/** Récupérer la base dans la branche d'un projet, et pousser. `runner` : `{ setTarget, runTaskFollowup, pushTarget, syncTaskStatus }`
    (le runner de session, passé par l'appelant pour ne pas l'importer en rond).
    Rend `{ etat: 'a_jour' | 'recupere' | 'agent', commits }`. */
async function recuperer(task, targetId, onLog, runner) {
  const tg = db.prepare('SELECT * FROM task_target WHERE id = ? AND task_id = ?').get(Number(targetId), task.id);
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  if (tg.status !== 'pushed') throw new Error(t('err.base.merge-not-pushed'));
  const cfg = getConfig();
  const projet = (db.prepare('SELECT project FROM repo WHERE id = ?').get(tg.repo_id) || {}).project || `#${tg.repo_id}`;
  const base = await baseDe(cfg, tg);
  if (!base || base === tg.branch) throw new Error(t('err.base.merge-no-base'));
  const echouer = (e) => { runner.setTarget(tg.id, { last_error: String(e.message).slice(0, 2000) }); throw e; };
  let r;
  try { r = await rattrapage.recuperer(cfg, { repo_id: tg.repo_id, source: base, target: tg.branch }, onLog); } catch (e) { echouer(e); }
  if (r.etat === 'sans_ancetre') echouer(new Error(t('err.chaine.maj-unrelated', { project: projet, base })));
  if (r.etat === 'a_jour') {
    ecrire(tg.id, 0, 0);
    onLog(t('log.task.base.up-to-date', { base }));
    runner.syncTaskStatus(task.id);
    return { etat: 'a_jour', commits: 0 };
  }
  if (r.etat === 'recupere') {
    // Le commit de merge poussé devient celui du projet ; la branche est à jour, plus rien à signaler.
    runner.setTarget(tg.id, { commit_sha: r.commit_sha, last_error: null, mr_conflicts: 0 });
    ecrire(tg.id, 0, 0);
    onLog(t('log.task.base.merged', { base, n: r.commits, count: r.commits }));
    runner.syncTaskStatus(task.id);
    return { etat: 'recupere', commits: r.commits };
  }
  // En conflit : rien n'est résolu ici. Un merge laissé ouvert entre la vérification et le merge est refermé.
  if (r.merge_id) { try { await gitmerge.abandonner(cfg, r.merge_id); } catch { /* best-effort */ } }
  onLog(t('log.task.base.conflicts', { base, n: r.conflits.length, count: r.conflits.length, fichiers: r.conflits.slice(0, 30).join(', ') }));
  await runner.runTaskFollowup(task, consigne(tg, projet, base, r.conflits.slice(0, 30)), onLog, { targetIds: [tg.id] });
  const apres = db.prepare('SELECT status FROM task_target WHERE id = ?').get(tg.id);
  // La passe a commité son merge : Mergerie pousse, sans forçage. Restée en question ou en erreur : rien à pousser.
  if (apres && apres.status === 'committed') await runner.pushTarget(task.id, tg.id, onLog);
  // La mesure suivante dira ce qu'il en est vraiment : d'ici là, on ne garde pas un retard périmé à l'écran.
  db.prepare('UPDATE task_target SET base_behind = NULL, base_behind_conflict = NULL, base_behind_at = NULL WHERE id = ?').run(tg.id);
  runner.syncTaskStatus(task.id);
  return { etat: 'agent', commits: r.commits };
}

module.exports = { mesurerTour, recuperer, aMesurer, MAX_PAR_TOUR };
