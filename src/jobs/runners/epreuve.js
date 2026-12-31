'use strict';
/* L'exécutant de l'épreuve du vérificateur (`verify/epreuve.js`), calqué sur celui d'une vérification — sans commentaire
   sur la forge ni Jira, sans enchaînement, sans notification de plus : le résultat est une information. */
const db = require('../../db');
const epreuve = require('../../verify/epreuve');
const { getConfig } = require('../../data/config');
const { t } = require('../../core/i18n');
const { enregistrer, logLine, setJob } = require('../file');

async function runProbeJob(jobId, probeId) {
  setJob(jobId, { status: 'running', total: 1, done_count: 0, started_at: new Date().toISOString(), message: t('job.msg.starting') });
  logLine(jobId, null, t('log.job.probe-start', { id: probeId }));
  const onLog = (msg) => { logLine(jobId, null, msg); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  // La sortie des commandes au journal ; le message du job porte l'étape (« témoin », « cassure 2/4 »).
  onLog.ligne = (msg) => logLine(jobId, null, msg);
  onLog.statut = (msg) => setJob(jobId, { message: String(msg).slice(0, 180) });
  try {
    const statut = await epreuve.executer(probeId, getConfig(), onLog);
    const fin = statut === 'stopped' ? 'stopped' : 'done';
    setJob(jobId, { status: fin, done_count: 1, finished_at: new Date().toISOString(), message: '' });
    logLine(jobId, null, t('log.job.probe-end', { statut: t(`probe.status.${statut}`) }));
  } catch (e) {
    logLine(jobId, null, t('log.job.probe-error', { message: e.message }));
    setJob(jobId, { status: 'error', finished_at: new Date().toISOString(), message: e.message });
    db.prepare(`UPDATE verifier_probe SET status = 'error', error = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')`)
      .run(String(e.code || e.message || '').slice(0, 500), new Date().toISOString(), probeId);
    db.prepare("UPDATE verifier_probe_item SET outcome = 'skipped' WHERE probe_id = ? AND outcome = 'pending'").run(probeId);
  }
}

enregistrer('probe', runProbeJob);

module.exports = { runProbeJob };
