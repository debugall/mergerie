'use strict';
/* L’exécutant d’une question libre.
   Extrait de jobs.js (réorganisation de src/ par couches) : les corps sont ceux d'origine, au mot près. */
const db = require('../../db');
const proc = require('../../core/proc');
const notify = require('../../core/notify');
const events = require('../../core/events');
const asker = require('../../session/asker');
const planJira = require('../../session/plan');
const { t } = require('../../core/i18n');
const { suiviAutomatique } = require('../apres-session');
const { enregistrer, logLine, marquerFinExecution, setJob } = require('../file');

async function runAskJob(jobId, questionId, opts = {}) {
  setJob(jobId, { status: 'running', total: 1, done_count: 0, started_at: new Date().toISOString(), message: t('job.msg.starting') });
  logLine(jobId, null, t('log.job.ask-start', { id: jobId }));
  const onLog = (msg, annexe) => { logLine(jobId, null, msg, annexe); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  events.emit('session.started', { kind: 'ask', id: questionId, action: 'run' }).catch(() => {});
  let fin = 'done';
  try {
    const r = await asker.runQuestion(questionId, onLog, opts);
    if (proc.isCancelled()) {
      db.prepare("UPDATE question SET status = 'new', updated_at = ? WHERE id = ?").run(new Date().toISOString(), questionId);
      logLine(jobId, null, t('log.job.stopped'));
      setJob(jobId, { status: 'stopped', finished_at: new Date().toISOString(), message: '' });
      fin = 'stopped';
      return;
    }
    setJob(jobId, { status: 'done', done_count: 1, finished_at: new Date().toISOString(), message: '' });
    logLine(jobId, null, t('log.job.ask-end', { id: jobId }));
    // LE PLAN D'UN LOT DE TICKETS sur dépôts locaux seuls : sa session est cette question — ses blocs extraits, ou ses questions.
    try { planJira.apresRunQuestion(db.prepare('SELECT * FROM question WHERE id = ?').get(questionId), onLog); }
    catch (e) { onLog(t('agents.log.output-failed', { message: e.message })); }
    /* L'IA A DEMANDÉ UNE PRÉCISION : la question attend, et aucun suivi automatique ne part — il répondrait à
       côté. Elle se lit sur la pastille de Dev IA, en Supervision et dans « À faire ». */
    if (r && r.needsInput) {
      notify.push('needs_input', { question_id: questionId });
      return;
    }
    if (!suiviAutomatique('ask', questionId, onLog)) notify.push('session_done', { question_id: questionId });
  } catch (e) {
    if (proc.isCancelled()) {
      db.prepare("UPDATE question SET status = 'new', updated_at = ? WHERE id = ?").run(new Date().toISOString(), questionId);
      setJob(jobId, { status: 'stopped', finished_at: new Date().toISOString(), message: '' });
      fin = 'stopped';
      return;
    }
    fin = 'error';
    const full = (e && e.stack) ? `${e.message}\n\n${e.stack}` : String(e && e.message || e);
    db.prepare("UPDATE question SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
      .run(full, new Date().toISOString(), questionId);
    logLine(jobId, null, t('log.job.ask-error', { message: e.message }));
    try { planJira.marquerErreur(null, e.message, planJira.planDeQuestion(questionId)); } catch { /* le plan non plus */ }
    setJob(jobId, { status: 'error', finished_at: new Date().toISOString(), message: e.message });
    notify.push('job_failed', { question_id: questionId, message: String(e.message).slice(0, 200) });
  } finally {
    marquerFinExecution('question', questionId);
    events.emit('session.finished', { kind: 'ask', id: questionId, action: 'run', status: fin }).catch(() => {});
  }
}

enregistrer('ask', runAskJob);

module.exports = {
  runAskJob,
};
