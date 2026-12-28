'use strict';
/* L'exécutant de « Demander l'avis de l'IA » dans le fil d'une session d'équipe (`session/fil-ia.js`) : un appel
   d'agent en lecture seule, dont la réponse entre dans le fil comme un message. Le message part tout de suite vers
   le dépôt de données, comme un message écrit à la main — sans attendre la cadence de synchro. */
const filIa = require('../../session/fil-ia');
const store = require('../../data/store');
const datasync = require('../../data/datasync');
const proc = require('../../core/proc');
const { t } = require('../../core/i18n');
const { enregistrer, logLine, setJob } = require('../file');

const fini = (jobId, patch) => setJob(jobId, { finished_at: new Date().toISOString(), ...patch });

async function runFilAvisJob(jobId, taskId, opts = {}) {
  logLine(jobId, null, t('log.job.fil-avis-start', { id: jobId }));
  setJob(jobId, { status: 'running', started_at: new Date().toISOString(), message: t('job.msg.starting') });
  const onLog = (msg) => { logLine(jobId, null, msg); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  try {
    const uid = await filIa.demander(taskId, opts, onLog, () => proc.isCancelled());
    if (!uid) { fini(jobId, { status: 'stopped', message: t('job.msg.cancelled-queued') }); return; }
    logLine(jobId, null, t('log.job.fil-avis-end'));
    fini(jobId, { status: 'done', done_count: 1, total: 1, message: '' });
    try {
      store.ecouler();
      if (datasync.estConfigure()) Promise.resolve().then(() => datasync.commiter()).then(() => datasync.tour()).catch(() => { /* le prochain tour le reprendra */ });
    } catch { /* l'avis est dans le fil ; il partira au prochain tour */ }
  } catch (e) {
    if (proc.isCancelled()) { fini(jobId, { status: 'stopped', message: t('job.msg.cancelled-queued') }); return; }
    logLine(jobId, null, t('log.job.fil-avis-error', { message: e.message }));
    fini(jobId, { status: 'error', message: String(e.message || e).split('\n')[0].slice(0, 300) });
  }
}

enregistrer('fil-avis', runFilAvisJob);

module.exports = { runFilAvisJob };
