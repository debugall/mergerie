'use strict';
/* L’exécutant d’une session hors dépôt.
   Extrait de jobs.js (réorganisation de src/ par couches) : les corps sont ceux d'origine, au mot près. */
const db = require('../../db');
const proc = require('../../core/proc');
const notify = require('../../core/notify');
const events = require('../../core/events');
const localcoder = require('../../session/localcoder');
const { t } = require('../../core/i18n');
const { suiviAutomatique } = require('../apres-session');
const { suivisUnitesAuto } = require('../suivis-unites');
const apresLocal = require('../apres-local');
const chaineLocale = require('../chaine-locale');
const { enregistrer, logLine, marquerFinExecution, setJob } = require('../file');
const cli = require('../../agent/cli');

// Exécute une session « Codage hors dépôt » : l'IA code dans chaque dossier local, en
// place, sans git. Un seul job de fond ; les dossiers sont traités en série.
/* Une conversation de l'assistant (Git → Dépôt local) ne notifie pas : celui qui l'a lancée a le fil sous les yeux,
   et la notification mènerait à Sessions, où elle n'est pas. */
function prevenir(type, charge) {
  const lt = db.prepare('SELECT origine FROM local_task WHERE id = ?').get(charge.local_task_id);
  if (lt && lt.origine === 'assistant') return;
  notify.push(type, charge);
}

async function runLocalJob(jobId, taskId, opts = {}) {
  setJob(jobId, { status: 'running', total: 1, done_count: 0, started_at: new Date().toISOString(), message: t('job.msg.starting') });
  logLine(jobId, null, t('log.job.local-start', { id: jobId }));
  const onLog = (msg, annexe) => { logLine(jobId, null, msg, annexe); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  events.emit('session.started', { kind: 'local', id: taskId, action: 'run' }).catch(() => {});
  let fin = 'done';
  try {
    // Le binaire choisi par la session (`local_task.cli_id`), posé sur le contexte du job.
    /* `opts.converger` : « Converger » depuis la carte — coder ce qui reste, pousser, puis la MR et la
       boucle de convergence, sans dépendre des cases cochées à la création. */
    const converger = opts.converger || null;
    // Les dossiers que ce job traite (vide = tous) : ceux dont la MR peut partir à la fin.
    const traites = opts.dirIds || (opts.answersDirId ? [opts.answersDirId] : null);
    await cli.avecSession(db.prepare('SELECT cli_id, cli_name FROM local_task WHERE id = ?').get(taskId), onLog,
      () => (converger ? apresLocal.preparerConvergence(taskId, onLog) : localcoder.runLocal(taskId, onLog, opts)));
    if (proc.isCancelled()) {
      db.prepare("UPDATE local_task SET status = 'new', updated_at = ? WHERE id = ?").run(new Date().toISOString(), taskId);
      logLine(jobId, null, t('log.job.stopped'));
      setJob(jobId, { status: 'stopped', finished_at: new Date().toISOString(), message: '' });
      fin = 'stopped';
      return;
    }
    /* UN DOSSIER ATTEND UNE RÉPONSE : ce n'est ni une fin ni un échec. On prévient, et
       surtout on n'arme PAS le suivi automatique — il repartirait sur une question
       restée sans réponse. */
    /* …ou un PLAN attend son approbation (« Planifier d'abord ») : la même attente, rien ne repartira seul. */
    const attente = db.prepare("SELECT COUNT(*) c FROM local_task_dir WHERE task_id = ? AND status = 'needs_input'").get(taskId).c;
    const plans = db.prepare("SELECT COUNT(*) c FROM local_task_dir WHERE task_id = ? AND status = 'planned'").get(taskId).c;
    if (attente || plans) {
      fin = 'needs_input';
      /* LES DOSSIERS PRÊTS N'ATTENDENT PAS LES AUTRES : un dossier dont le plan est approuvé, codé et poussé
         a sa MR (et sa convergence) maintenant — sans quoi sa frise restait arrêtée avant « Merge request »
         tant qu'un autre dossier attendait son plan ou une réponse. Ceux de CE job (et les poussés encore sans
         MR) : un dossier déjà publié par un job précédent n'est pas reconvergé. */
      await cli.avecSession(db.prepare('SELECT cli_id, cli_name FROM local_task WHERE id = ?').get(taskId), onLog,
        () => apresLocal.publier(taskId, onLog, converger, { dirIds: traites }));
      prevenir('needs_input', { local_task_id: taskId, ...(attente ? {} : { plan: 1 }) });
    } else {
      // La MR et la convergence d'abord : un suivi armé repartirait sur une branche encore en chantier.
      await cli.avecSession(db.prepare('SELECT cli_id, cli_name FROM local_task WHERE id = ?').get(taskId), onLog, () => apresLocal.publier(taskId, onLog, converger, { dirIds: traites }));
      if (converger) localcoder.syncStatus(taskId);
      /* La chaîne de validation, s'il y en a une : sa session de validation suit les SHA que les dossiers viennent
         de pousser. Une erreur ici ne fait pas échouer la passe : le code est poussé, la chaîne le dira. */
      try { await chaineLocale.synchroniser(taskId, onLog); } catch (e) { onLog(t('log.chaine.local.error', { message: e.message })); }
      if (!suiviAutomatique('local', taskId, onLog)) prevenir('session_done', { local_task_id: taskId });
    }
    // Les suivis armés des dossiers, un job chacun, derrière celui-ci — même si un autre dossier attend une réponse.
    suivisUnitesAuto('local', taskId, onLog);
    /* Terminé APRÈS la MR, la convergence et la chaîne : elles tournent dans ce job. Posé avant, le journal disait
       « terminé » pendant que la convergence faisait défiler ses commandes. */
    setJob(jobId, { status: 'done', done_count: 1, finished_at: new Date().toISOString(), message: '' });
    logLine(jobId, null, t('log.job.local-end', { id: jobId }));
  } catch (e) {
    if (proc.isCancelled()) {
      db.prepare("UPDATE local_task SET status = 'new', updated_at = ? WHERE id = ?").run(new Date().toISOString(), taskId);
      setJob(jobId, { status: 'stopped', finished_at: new Date().toISOString(), message: '' });
      fin = 'stopped';
      return;
    }
    fin = 'error';
    const full = (e && e.stack) ? `${e.message}\n\n${e.stack}` : String(e && e.message || e);
    db.prepare("UPDATE local_task SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?").run(full, new Date().toISOString(), taskId);
    logLine(jobId, null, t('log.job.local-error', { message: e.message }));
    setJob(jobId, { status: 'error', finished_at: new Date().toISOString(), message: e.message });
    prevenir('job_failed', { local_task_id: taskId, message: String(e.message).slice(0, 200) });
  } finally {
    marquerFinExecution('local_task', taskId);
    events.emit('session.finished', { kind: 'local', id: taskId, action: 'run', status: fin }).catch(() => {});
  }
}

enregistrer('local', runLocalJob);

module.exports = {
  runLocalJob,
};
