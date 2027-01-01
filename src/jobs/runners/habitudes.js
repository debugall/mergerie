'use strict';
/* L'exécutant de « Chercher les habitudes » (Statistiques → Qualité) : un appel IA sur la base, aucun clone touché. */
const habitudes = require('../../review/habitudes');
const proc = require('../../core/proc');
const { t } = require('../../core/i18n');
const { enregistrer, logLine, setJob } = require('../file');

async function runHabitudesJob(jobId, runId) {
  const fini = (patch) => setJob(jobId, { finished_at: new Date().toISOString(), ...patch });
  const onLog = (msg) => { logLine(jobId, null, msg); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  logLine(jobId, null, t('log.job.habits-start', { id: jobId }));
  setJob(jobId, { status: 'running', started_at: new Date().toISOString(), message: t('job.msg.starting') });
  try {
    const groupes = await habitudes.chercher(runId, onLog);
    if (proc.isCancelled()) { fini({ status: 'stopped', message: t('job.msg.cancelled-queued') }); return; }
    logLine(jobId, null, t('log.job.habits-end', { n: groupes.length, count: groupes.length }));
    fini({ status: 'done', done_count: 1, total: 1, message: '' });
  } catch (e) {
    if (proc.isCancelled()) { fini({ status: 'stopped', message: t('job.msg.cancelled-queued') }); return; }
    logLine(jobId, null, t('log.job.habits-error', { message: e.message }));
    fini({ status: 'error', message: e.message });
  }
}

enregistrer('habitudes', runHabitudesJob);

module.exports = { runHabitudesJob };
