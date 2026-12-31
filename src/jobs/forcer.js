'use strict';
/* FORCER LA FIN D'UN JOB QUI NE REND PAS LA MAIN. « Stop » tue le processus en cours et attend que le job sorte de
 * lui-même ; un job figé sur autre chose qu'un processus, ou figé après sa fin affichée (il range ses résultats),
 * gardait sa place et ses dépôts jusqu'au redémarrage. Ici : le même Stop, trois secondes pour sortir proprement, puis
 * la place est rendue d'autorité et ce que le job portait est remis debout.
 *
 * Le code du job abandonné peut encore se réveiller. Son contexte reste ANNULÉ : il ne lancera plus aucun git ni aucun
 * agent, donc il ne touchera pas au clone que le suivant occupe. */
const db = require('../db');
const proc = require('../core/proc');
const { t } = require('../core/i18n');
const { active, setJob, logLine } = require('./file');
const { attendreFin, conclureVerifAnnulee } = require('./ordonnanceur');

const DELAI_PROPRE_MS = 3000;
const RANGEMENT_NORMAL_MS = 15000;   // un job fini range en quelques secondes : au-delà, on propose de forcer
const ARRET_NORMAL_MS = 5000;

/* Les jobs qui tiennent encore la file alors qu'ils devraient l'avoir quittée : fini en base, ou arrêté, depuis un moment. */
function jobsFiges(maintenant = Date.now()) {
  const out = [];
  for (const [id, a] of active.entries()) {
    const j = db.prepare('SELECT status, finished_at FROM job WHERE id = ?').get(id);
    const fini = j && !['running', 'queued'].includes(j.status) && maintenant - Date.parse(j.finished_at || '') > RANGEMENT_NORMAL_MS;
    const arrete = a.ctx && a.ctx.cancelledAt && maintenant - a.ctx.cancelledAt > ARRET_NORMAL_MS;
    if (fini || arrete) out.push(id);
  }
  return out;
}

/* Ce que le job laissait « en cours », pour son seul objet : le pendant, à un job près, de `reconcilierTravauxCoupes`. */
function remettreDebout(e, now) {
  const raison = t('job.msg.forced');
  const maj = (table, cle, id) => db.prepare(`UPDATE ${table} SET status = 'error', last_error = ?, updated_at = ? WHERE ${cle} = ? AND status = 'running'`).run(raison, now, id);
  if (['task', 'converge-session', 'reconcile'].includes(e.kind) && e.taskId) { maj('task', 'id', e.taskId); maj('task_target', 'task_id', e.taskId); }
  if (e.kind === 'local' && e.taskId) { maj('local_task', 'id', e.taskId); maj('local_task_dir', 'task_id', e.taskId); }
  if (e.kind === 'ask' && e.taskId) maj('question', 'id', e.taskId);
  conclureVerifAnnulee(e, now);
}

async function forcerFin(jobId) {
  const id = Number(jobId);
  const a = active.get(id);
  if (!a) throw Object.assign(new Error(t('err.job-introuvable')), { code: 'BUSY' });
  proc.cancel(a.ctx);
  if (await attendreFin(id, { timeoutMs: DELAI_PROPRE_MS })) return { ok: true, force: false };
  const now = new Date().toISOString();
  const j = db.prepare('SELECT status FROM job WHERE id = ?').get(id);
  // Un job déjà terminé garde son statut : son travail est fait, seul le rangement est abandonné.
  if (j && ['running', 'queued'].includes(j.status)) {
    setJob(id, { status: 'stopped', finished_at: now, message: t('job.msg.forced') });
    remettreDebout(a.entry, now);
  }
  logLine(id, null, `⚠ ${t('job.msg.forced')}`);
  a.liberer();
  return { ok: true, force: true };
}

module.exports = { forcerFin, jobsFiges };
