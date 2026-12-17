'use strict';
/* LE COCKPIT : ce qui tourne, ce qui attend l'utilisateur, ce qui vient d'aboutir — les sessions de codage
   (sur dépôt et hors dépôt) et leur chaîne de validation, sur un écran qu'on laisse ouvert le matin. Une lecture, aucun appel sortant :
   l'état des sessions, de leur chaîne et du job qui les porte.

   « À toi » : une session qui pose une question ou attend l'approbation de son plan, une chaîne arrêtée
   (base ou branche cassée, diagnostic qui n'accuse pas la branche, scénario en échec), une session en
   erreur. « Prêt à lancer » : une session enregistrée sans être lancée (« Lancer ma journée », bouton
   « Enregistrer sans lancer »), lancée d'ici une à une. « En cours » : une session qui tourne ou attend son tour, une chaîne qui avance. « Terminé » :
   ce qui a abouti depuis vingt-quatre heures — chaîne validée ou toute verte, ou session poussée sans
   chaîne. Les sessions plus vieilles que FENETRE_JOURS sans mouvement n'y sont pas.

   La SESSION DE VALIDATION d'une session hors dépôt (`task.local_task_id`, `chaine-locale.js`) n'a pas de ligne :
   sa chaîne se lit sur la ligne de sa session hors dépôt, qui la range (`validation_task_id` y mène). */
const db = require('../db');
const chaineVerif = require('./chaine-verif');
const workflow = require('./workflow');
const { jobEnCoursPour, jobLocalEnCoursPour } = require('./ordonnanceur');

const FENETRE_JOURS = 3;
const lire = (j, defaut) => { try { return JSON.parse(j); } catch { return defaut; } };

/* Ce qui, dans une chaîne arrêtée, attend l'utilisateur — dit en une ligne de faits (l'écran traduit). */
function raisonsChaine(c) {
  const out = [];
  for (const s of c.steps || []) {
    if (s.erreur) out.push({ quoi: 'erreur', nom: s.verifier_name, detail: s.erreur });
    else if (s.base.etat === 'broken') out.push({ quoi: 'base', nom: s.verifier_name });
    else if (s.head.etat === 'broken') out.push({ quoi: 'branche', nom: s.verifier_name, cause: s.diag ? s.diag.cause : null, detail: s.diag ? s.diag.preuve : '' });
  }
  if (c.scenario && c.scenario.erreur) out.push({ quoi: 'scenario', detail: c.scenario.erreur });
  else if (c.scenario && c.scenario.run && c.scenario.run.etat === 'broken') out.push({ quoi: 'scenario', detail: (c.scenario.fichiers || []).join(' ') });
  return out;
}

function construire({ maintenant = new Date() } = {}) {
  const depuis = new Date(maintenant.getTime() - FENETRE_JOURS * 86400000).toISOString();
  const hier = new Date(maintenant.getTime() - 86400000).toISOString();
  const taches = db.prepare(`SELECT t.* FROM task t WHERE t.kind = 'code' AND t.local_task_id IS NULL AND t.updated_at >= ?
    ORDER BY t.updated_at DESC LIMIT 200`).all(depuis);
  const aToi = []; const pret = []; const enCours = []; const termine = [];
  for (const t of taches) {
    const projets = db.prepare(`SELECT r.project, tt.branch, tt.status FROM task_target tt JOIN repo r ON r.id = tt.repo_id
      WHERE tt.task_id = ? ORDER BY tt.id`).all(t.id);
    const chaine = t.verify_chain ? chaineVerif.resume(t.id) : null;
    const job = jobEnCoursPour(t.id);
    const ligne = {
      task_id: t.id, label: t.label || String(t.prompt || '').split('\n')[0].slice(0, 120), status: t.status, jira_key: t.jira_key || null,
      // « Supprimer » emporte les sessions du même ticket : la confirmation dit combien.
      n_ticket: t.jira_key ? db.prepare("SELECT COUNT(*) c FROM task WHERE jira_key = ? AND kind = 'code'").get(t.jira_key).c : 1,
      projets: projets.map((p) => ({ project: p.project, branch: p.branch })), chaine, updated_at: t.updated_at,
      // Toutes les étapes de son déroulé, et celle où elle en est.
      workflow: workflow.frise(t, { chaine, job }),
      job: job ? { en_file: job.enFile, message: (db.prepare('SELECT message FROM job WHERE id = ?').get(job.jobId) || {}).message || '' } : null,
    };
    if (t.status === 'needs_input' || t.status === 'planned') aToi.push({ ...ligne, quoi: t.status === 'planned' ? 'plan' : 'question' });
    else if (t.status === 'error' && !job) aToi.push({ ...ligne, quoi: 'erreur', detail: String(t.last_error || '').split('\n')[0].slice(0, 300) });
    else if (chaine && chaine.status === 'attention' && !job) aToi.push({ ...ligne, quoi: 'chaine', raisons: raisonsChaine(chaine) });
    else if (t.status === 'new' && !job) pret.push(ligne);
    else if (job || t.status === 'running' || (chaine && chaine.status === 'running')) enCours.push(ligne);
    else if (t.updated_at >= hier && (chaine ? ['validated', 'passed'].includes(chaine.status) : ['pushed', 'committed'].includes(t.status))) termine.push(ligne);
  }
  horsDepot({ depuis, hier, aToi, pret, enCours, termine });
  // Les deux familles mêlées, la plus récente d'abord dans chaque section.
  for (const l of [aToi, pret, enCours, termine]) l.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  return { a_toi: aToi, pret, en_cours: enCours, termine, fenetre_jours: FENETRE_JOURS };
}

/* LES SESSIONS HORS DÉPÔT, rangées par les mêmes règles — dossier par dossier : un dossier en erreur est « à toi »
   même quand un autre attend son plan, et la ligne nomme les dossiers en échec avec leur erreur. Elles portent
   `kind: 'local'` et `local_id` ; l'écran ouvre leur carte dans « Codage sur dépôt local ». */
function horsDepot({ depuis, hier, aToi, pret, enCours, termine }) {
  const sessions = db.prepare(`SELECT * FROM local_task WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT 200`).all(depuis);
  for (const lt of sessions) {
    const dirs = db.prepare('SELECT id, dir_label, branch, status, last_error FROM local_task_dir WHERE task_id = ? ORDER BY id').all(lt.id);
    const job = jobLocalEnCoursPour(lt.id);
    // Sa session de validation : la chaîne qu'elle porte, et ce qu'elle fait tourner (diagnostic, correction).
    const val = lt.verify_chain ? db.prepare('SELECT id FROM task WHERE local_task_id = ? ORDER BY id DESC LIMIT 1').get(lt.id) : null;
    const chaine = val ? chaineVerif.resume(val.id) : null;
    const jobVal = val ? jobEnCoursPour(val.id) : null;
    const erreurs = job ? [] : dirs.filter((d) => d.status === 'error')
      .map((d) => ({ dossier: d.dir_label || '?', detail: String(d.last_error || '').split('\n')[0].slice(0, 300) }));
    const ligne = {
      kind: 'local', local_id: lt.id, label: lt.label || String(lt.prompt || '').split('\n')[0].slice(0, 120), status: lt.status,
      projets: dirs.map((d) => ({ project: d.dir_label || '?', branch: d.branch || lt.branch || '' })), erreurs, updated_at: lt.updated_at,
      validation_task_id: val ? val.id : null, chaine,
      workflow: workflow.friseLocale(lt, { job }),
      job: job ? { en_file: job.enFile, message: (db.prepare('SELECT message FROM job WHERE id = ?').get(job.jobId) || {}).message || '' } : null,
    };
    if (lt.status === 'needs_input' || lt.status === 'planned') aToi.push({ ...ligne, quoi: lt.status === 'planned' ? 'plan' : 'question' });
    else if (!job && (lt.status === 'error' || erreurs.length)) {
      aToi.push({ ...ligne, quoi: 'erreur', detail: erreurs.length ? '' : String(lt.last_error || '').split('\n')[0].slice(0, 300) });
    } else if (chaine && chaine.status === 'attention' && !job && !jobVal) aToi.push({ ...ligne, quoi: 'chaine', raisons: raisonsChaine(chaine) });
    else if (lt.status === 'new' && !job) pret.push(ligne);
    else if (job || jobVal || lt.status === 'running' || (chaine && chaine.status === 'running')) enCours.push(ligne);
    else if (lt.updated_at >= hier && lt.status === 'done' && (!chaine || ['validated', 'passed'].includes(chaine.status))) termine.push(ligne);
  }
}

/* Les sessions qui peuvent servir de modèle à « Lancer ma journée » : celles qui ont une chaîne, ou qui
   convergent — c'est ce que les sessions de la journée leur reprennent. */
function modeles() {
  return db.prepare(`SELECT id, label, prompt, verify_chain, converge_after FROM task WHERE kind = 'code'
    AND (verify_chain IS NOT NULL OR converge_after = 1) ORDER BY updated_at DESC LIMIT 30`).all().map((t) => ({
    id: t.id, label: t.label || String(t.prompt || '').split('\n')[0].slice(0, 80), n: (lire(t.verify_chain, []) || []).length,
    converge: !!t.converge_after,
  }));
}

/* Le nombre de lignes « à toi » (sessions sur dépôt et hors dépôt), sans construire le cockpit : la pastille orange de Dev IA, relue avec
   l'état de l'application. Même règle que `construire`, en une requête. */
function compterAToi({ maintenant = new Date() } = {}) {
  const depuis = new Date(maintenant.getTime() - FENETRE_JOURS * 86400000).toISOString();
  return db.prepare(`SELECT t.id, t.status, v.status chaine FROM task t
    LEFT JOIN verif_chaine v ON v.task_id = t.id AND t.verify_chain IS NOT NULL
    WHERE t.kind = 'code' AND t.local_task_id IS NULL AND t.updated_at >= ? AND (t.status IN ('needs_input', 'planned', 'error') OR v.status = 'attention')`)
    .all(depuis)
    .filter((l) => l.status === 'needs_input' || l.status === 'planned' || !jobEnCoursPour(l.id)).length
    + db.prepare(`SELECT lt.id, lt.status, (SELECT v.id FROM task v WHERE v.local_task_id = lt.id ORDER BY v.id DESC LIMIT 1) val
      FROM local_task lt WHERE lt.updated_at >= ? AND (lt.status IN ('needs_input', 'planned', 'error')
      OR EXISTS (SELECT 1 FROM local_task_dir d WHERE d.task_id = lt.id AND d.status = 'error')
      OR (lt.verify_chain IS NOT NULL AND EXISTS (SELECT 1 FROM task v JOIN verif_chaine c ON c.task_id = v.id
        WHERE v.local_task_id = lt.id AND c.status = 'attention')))`).all(depuis)
      .filter((l) => l.status === 'needs_input' || l.status === 'planned' || (!jobLocalEnCoursPour(l.id) && !(l.val && jobEnCoursPour(l.val)))).length;
}

/* Le nombre de lignes « en cours » : l'indicateur d'activité de l'en-tête, relu avec l'état de l'application. Même
   règle que `construire` — une session qui attend l'utilisateur (question, plan, erreur sans job) n'y est pas. */
function compterEnCours({ maintenant = new Date() } = {}) {
  const depuis = new Date(maintenant.getTime() - FENETRE_JOURS * 86400000).toISOString();
  const surDepot = db.prepare(`SELECT t.id, t.status, v.status chaine FROM task t
    LEFT JOIN verif_chaine v ON v.task_id = t.id AND t.verify_chain IS NOT NULL
    WHERE t.kind = 'code' AND t.local_task_id IS NULL AND t.updated_at >= ? AND t.status NOT IN ('needs_input', 'planned')`).all(depuis)
    .filter((l) => jobEnCoursPour(l.id) || l.status === 'running' || (l.chaine === 'running' && l.status !== 'error')).length;
  const horsDepot = db.prepare(`SELECT lt.id, lt.status, EXISTS (SELECT 1 FROM local_task_dir d WHERE d.task_id = lt.id AND d.status = 'error') erreur,
    (SELECT v.id FROM task v WHERE v.local_task_id = lt.id ORDER BY v.id DESC LIMIT 1) val,
    (SELECT c.status FROM task v JOIN verif_chaine c ON c.task_id = v.id WHERE v.local_task_id = lt.id ORDER BY v.id DESC LIMIT 1) chaine
    FROM local_task lt WHERE lt.updated_at >= ? AND lt.status NOT IN ('needs_input', 'planned')`).all(depuis)
    .filter((l) => jobLocalEnCoursPour(l.id) || (l.val && jobEnCoursPour(l.val)) || ((l.status === 'running' || l.chaine === 'running') && !l.erreur)).length;
  return surDepot + horsDepot;
}

module.exports = { construire, compterAToi, compterEnCours, modeles, raisonsChaine, FENETRE_JOURS };
