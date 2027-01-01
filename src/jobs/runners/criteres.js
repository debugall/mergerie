'use strict';
/* L'exécutant des critères d'une MERGE REQUEST (lot 3) : le relevé (sur la branche cible) ou la lecture finale (sur la
   tête de la MR). Ceux d'une session restent des actions du job de session (`runners/task.js`). Ni statut de MR, ni
   suite, ni notification : le résultat se lit dans la fenêtre des critères. */
const db = require('../../db');
const proc = require('../../core/proc');
const { t } = require('../../core/i18n');
const criteres = require('../../session/criteres');
const criteresReleve = require('../../session/criteres-releve');
const criteresLecture = require('../../session/criteres-lecture');
const { enregistrer, logLine, setJob } = require('../file');

async function runCriteresJob(jobId, mrId, action, opts = {}) {
  setJob(jobId, { status: 'running', total: 1, done_count: 0, started_at: new Date().toISOString(), message: t('job.msg.starting') });
  const onLog = (msg) => { logLine(jobId, null, msg); setJob(jobId, { message: String(msg).slice(0, 180) }); };
  logLine(jobId, null, t('log.job.crit-mr-start', { id: mrId, action }));
  const p = criteres.porteurMr(mrId);
  if (!p) { setJob(jobId, { status: 'error', finished_at: new Date().toISOString(), message: t('err.mr-introuvable') }); return; }
  try {
    if (action === 'releve') await criteresReleve.relever(p, onLog, opts);
    else await criteresLecture.lire(p, onLog, { checkId: opts.checkId || null, consigne: opts.consigne || '' });
    setJob(jobId, { status: 'done', done_count: 1, finished_at: new Date().toISOString(), message: '' });
  } catch (e) {
    const arret = proc.isCancelled();
    onLog(t('log.task.crit-lecture-echec', { message: String(e && e.message).split('\n')[0] }));
    // Un relevé échoué (aucun dépôt lisible, dérive) laisse une trace : une version vide en erreur, la précédente intacte.
    setJob(jobId, { status: arret ? 'stopped' : 'error', finished_at: new Date().toISOString(), message: String(e && e.message).slice(0, 180) });
    if (opts.checkId) db.prepare("UPDATE criteria_check SET status = ?, error = ?, error_kind = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')")
      .run(arret ? 'stopped' : 'error', String(e && e.message).slice(0, 1000), arret ? null : 'outage', new Date().toISOString(), opts.checkId);
  }
}

enregistrer('criteria', runCriteresJob);

module.exports = { runCriteresJob };
