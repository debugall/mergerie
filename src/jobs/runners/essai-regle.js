'use strict';
/* L'exécutant de « Essayer sur une merge request » (Réglages → Règles de review) : un appel IA en lecture seule. */
const essai = require('../../review/essai-regle');
const proc = require('../../core/proc');
const { t } = require('../../core/i18n');
const { enregistrer, logLine, setJob } = require('../file');

async function runEssaiRegleJob(jobId, trialId) {
  const fini = (patch) => setJob(jobId, { finished_at: new Date().toISOString(), ...patch });
  const onLog = (msg) => { logLine(jobId, null, msg); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  logLine(jobId, null, t('log.job.rule-trial-start', { id: jobId }));
  setJob(jobId, { status: 'running', started_at: new Date().toISOString(), message: t('job.msg.starting') });
  try {
    const r = await essai.essayer(trialId, onLog);
    if (proc.isCancelled()) { fini({ status: 'stopped', message: t('job.msg.cancelled-queued') }); return; }
    logLine(jobId, null, t('log.job.rule-trial-end', { n: r.findings.length, count: r.findings.length }));
    fini({ status: 'done', done_count: 1, total: 1, message: '' });
  } catch (e) {
    if (proc.isCancelled()) { fini({ status: 'stopped', message: t('job.msg.cancelled-queued') }); return; }
    logLine(jobId, null, t('log.job.rule-trial-error', { message: e.message }));
    fini({ status: 'error', message: e.message });
  }
}

enregistrer('rule-trial', runEssaiRegleJob);

module.exports = { runEssaiRegleJob };
