'use strict';
/* L’ordonnanceur : lancer, promouvoir, arrêter, rejouer — et les `start…Job` que le reste de l’application appelle.
   Extrait de jobs.js (réorganisation de src/ par couches) : les corps sont ceux d'origine, au mot près. */
const path = require('node:path');
const db = require('../db');
const proc = require('../core/proc');
const { t } = require('../core/i18n');
const { MAX_RUNNING, RUNNERS, active, activeJob, canRetry, conflictsWithRunning, jobKeys, keysClash, mrRowById, mrsToReview, notifierFinDeJob, parallelBusy, queue, rememberRetry, setJob } = require('./file');

/* File d'attente SÉQUENTIELLE : un job à la fois, les suivants attendent. L'état est
   persisté en table `job` pour survivre à la fermeture d'onglet.

   Une VOIE SUPPLÉMENTAIRE existe, sur demande explicite : `startNow(jobId)` sort un job de
   la file et le lance à côté de celui qui tourne. Elle n'est pas automatique — deux jobs
   qui se marchent dessus dans le même clone git corrompent le dépôt, et c'est à l'humain
   de dire que les deux travaux sont indépendants. Mergerie vérifie quand même : deux jobs
   qui touchent le même dépôt ou le même dossier local sont REFUSÉS, pas seulement
   déconseillés. Une seule voie supplémentaire à la fois, pour que le panneau de logs reste
   lisible et que la charge reste bornée. */
let mainRunning = false;                 // la voie séquentielle est-elle occupée ?
function retryJob(jobId) {
  const job = db.prepare('SELECT * FROM job WHERE id = ?').get(Number(jobId));
  if (!canRetry(job)) { const e = new Error(t('err.job-non-rejouable')); e.code = 'BUSY'; throw e; }
  const sp = JSON.parse(job.retry);
  /* Un suivi rejoué d'ici : le brouillon que l'arrêt lui avait rendu (cf. `rendreSuivisCoupes`) part avec lui — sinon
     la carte proposerait de l'envoyer une seconde fois. */
  db.solderSuiviRejoue(sp);
  if (sp.fn === 'task') return startTaskJob(sp.taskId, sp.action, sp.opts);
  if (sp.fn === 'local') return startLocalJob(sp.taskId, sp.opts);
  if (sp.fn === 'ask') return startAskJob(sp.taskId, sp.opts);
  if (sp.fn === 'converge') return startConvergeJob(sp.mrId, sp.opts);
  if (sp.fn === 'converge-session') return startConvergeSessionJob(sp.taskId, sp.opts);
  if (sp.fn === 'merge-ai') return startMergeAiJob(sp.mergeId);
  if (sp.fn === 'periode') return startPeriodeJob(sp.periodeId);
  if (sp.fn === 'periode-resume') return startPeriodeResumeJob(sp.periodeId);
  if (sp.fn === 'habitudes') return startHabitudesJob(sp.runId);
  if (sp.fn === 'rule-trial') return startEssaiRegleJob(sp.trialId);
  return startJob(sp.kind, sp.mrIds, sp.opts);
}
/* Aiguillage : quel exécutant pour quelle sorte de job. Chaque exécutant s'est INSCRIT dans
   le registre de la file en se chargeant (`enregistrer`) : l'ordonnanceur ne connaît aucun
   d'eux par son nom de module, et aucun cycle ne se referme. */
function runEntry(e) {
  if (e.kind === 'task') return RUNNERS['task'](e.jobId, e.taskId, e.action, e.opts);
  if (e.kind === 'gitops') return RUNNERS['gitops'](e.jobId, e.payload);
  if (e.kind.startsWith('plugin:')) return RUNNERS['plugin'](e.jobId, e.payload);
  if (e.kind === 'converge') return RUNNERS['converge'](e.jobId, e.mrId, e.opts);
  if (e.kind === 'converge-session') return RUNNERS['converge-session'](e.jobId, e.taskId, e.opts);
  if (e.kind === 'local') return RUNNERS['local'](e.jobId, e.taskId, e.opts);
  if (e.kind === 'ask') return RUNNERS['ask'](e.jobId, e.taskId, e.opts);
  if (e.kind === 'reconcile') return RUNNERS['reconcile'](e.jobId, e.taskId, e.opts);
  if (e.kind === 'verify') return RUNNERS['verify'](e.jobId, e.verificationId);
  if (e.kind === 'probe') return RUNNERS['probe'](e.jobId, e.probeId);
  if (e.kind === 'criteria') return RUNNERS['criteria'](e.jobId, e.mrId, e.action, e.opts);
  if (e.kind === 'merge-ai') return RUNNERS['merge-ai'](e.jobId, e.mergeId);
  if (e.kind === 'periode') return RUNNERS['periode'](e.jobId, e.periodeId);
  if (e.kind === 'periode-resume') return RUNNERS['periode-resume'](e.jobId, e.periodeId);
  if (e.kind === 'rule-trial') return RUNNERS['rule-trial'](e.jobId, e.trialId);
  if (e.kind === 'habitudes') return RUNNERS['habitudes'](e.jobId, e.runId);
  if (e.kind === 'fil-avis') return RUNNERS['fil-avis'](e.jobId, e.taskId, e.opts);
  return RUNNERS.review(e.jobId, e.rows, e.kind, e.opts);
}
/* Exécute un job dans SON contexte d'annulation. `lane` distingue la voie séquentielle de
   la voie supplémentaire : seule la première enchaîne la file quand elle se libère. */
function launch(entry, lane) {
  /* Revue n°2 (P0.5) : un job mis en file sous une politique part sous celle EN VIGUEUR — remplacée, révoquée ou
     expirée entre-temps, c'est la nouvelle qui juge. */
  try { require('../core/politique').aJour(); } catch { /* le contrôle de chaque lancement relit de toute façon */ }
  const { ctx, done } = proc.run(() => runEntry(entry));
  let libere = false;
  /* UNE SEULE FOIS : à la fin du job, ou d'autorité (`forcer.js`) — le job abandonné qui se réveille ensuite ne doit
     pas rendre une seconde fois une voie que le suivant occupe. */
  const liberer = () => {
    if (libere) return;
    libere = true;
    active.delete(entry.jobId);
    if (lane === 'main') mainRunning = false;
    /* On retente la file à la fin de N'IMPORTE quel job, pas seulement d'un job principal :
       la tête de file peut être bloquée par un CONFLIT avec un job parallèle, et c'est la
       fin de celui-ci qui la débloque. Sans ça, la voie séquentielle resterait à l'arrêt
       avec une file pleine. */
    if (queue.length) setImmediate(pump);
    // Plus rien en cours : on efface un éventuel drapeau d'annulation ambiant resté armé.
    // Sinon les opérations git HORS file (explorateur, tag-author, find-ref) échoueraient
    // à tort avec « Job arrêté par l'utilisateur ».
    if (!active.size) proc.reset();
    // Le job est sorti des actifs, son statut est écrit : un lancement de pipeline qui l'attendait avance.
    notifierFinDeJob(entry.jobId);
  };
  active.set(entry.jobId, { ctx, entry, lane, liberer });
  return done.finally(liberer);
}
/* LE PARALLÉLISME EST AUTOMATIQUE POUR CE QUI NE SE TOUCHE PAS. Une review automatique sur le
   dépôt A n'a aucune raison de retarder une session sur le dépôt B : les clés de conflit
   (`jobKeys`) disent exactement ce que chaque job va toucher, et c'est elles qui décident —
   pas la position dans la file. Ce qui reste vrai :
   — deux jobs qui partagent une clé se SÉRIALISENT, dans l'ordre de la file : un job n'en
     double jamais un plus ancien qui touche le même dépôt ou le même dossier ;
   — un job au périmètre inconnu (`*`) attend que tout soit fini, et bloque tout derrière lui ;
   — les jobs lancés À LA MAIN passent avant les automatiques (`opts.auto` : reviews de la
     découverte, sessions programmées) — c'est l'humain qui attend, pas la machine ;
   — `MAX_RUNNING` borne le tout : au-delà de quelques agents, ils rament ensemble. */
const estAuto = (e) => !!(e && e.opts && e.opts.auto);
/* LES TESTS D'UN DÉPÔT NE TOURNENT QU'UN À LA FOIS : une vérification réserve chaque dépôt qu'elle couvre
   (`repo:<id>`, `jobKeys`), si bien que deux sessions qui rejouent leurs tests sur le même dépôt de tests
   passent l'une après l'autre — y compris une vérification lancée à la main. Le job qui attend le dit : le
   dépôt, le vérificateur qui tourne et la session qui l'a lancé. */
const attentesDites = new Map();   // jobId → le job qui le fait attendre, déjà écrit
function direAttenteVerif(e, bloquants) {
  if (e.kind !== 'verify') return;
  const mienne = jobKeys(e);
  for (const id of bloquants) {
    const a = active.get(id);
    if (!a || a.entry.kind !== 'verify') continue;
    const commun = [...jobKeys(a.entry)].find((k) => k.startsWith('repo:') && mienne.has(k));
    if (!commun) continue;
    if (attentesDites.get(e.jobId) === id) return;
    attentesDites.set(e.jobId, id);
    const v = db.prepare(`SELECT v.id, f.name, c.task_id FROM verification v LEFT JOIN verifier f ON f.id = v.verifier_id
      LEFT JOIN verif_chaine c ON c.id = v.chaine_id WHERE v.id = ?`).get(a.entry.verificationId) || {};
    const repo = db.prepare('SELECT project FROM repo WHERE id = ?').get(Number(commun.slice(5))) || {};
    setJob(e.jobId, { message: t(v.task_id ? 'job.msg.waiting-test-repo' : 'job.msg.waiting-test-repo-hand', { project: repo.project || commun, verifier: v.name || `#${v.id}`, id: v.task_id }) });
    return;
  }
}
function prochainLancable() {
  const ordre = [...queue.keys()].sort((a, b) => (Number(estAuto(queue[a])) - Number(estAuto(queue[b]))) || (a - b));
  for (const i of ordre) {
    const e = queue[i];
    const bloquants = conflictsWithRunning(e);
    if (bloquants.length) { direAttenteVerif(e, bloquants); continue; }
    const mienne = jobKeys(e);
    /* On ne double pas un job plus ancien qui touche la même chose — sauf un automatique,
       qu'un job à la main a le droit de devancer. */
    const devant = queue.slice(0, i).filter((q) => estAuto(e) || !estAuto(q));
    if (devant.some((q) => keysClash(mienne, jobKeys(q)))) continue;
    return i;
  }
  return -1;
}
async function pump() {
  while (queue.length && active.size < MAX_RUNNING) {
    const i = prochainLancable();
    if (i === -1) return;
    const [entry] = queue.splice(i, 1);
    attentesDites.delete(entry.jobId);
    // La voie « principale » n'est plus qu'un nom d'onglet : le premier lancé quand rien ne tourne.
    const lane = mainRunning ? 'extra' : 'main';
    if (lane === 'main') mainRunning = true;
    launch(entry, lane);
  }
}
/* ATTENDRE QU'UN JOB SOIT FINI — arrêté, en erreur ou terminé. `launch` retire le job des actifs
   dans son `finally` : c'est ce qu'on guette. Sert à « stopper et reprendre avec cette consigne »,
   qui ne peut relancer la session qu'une fois son job sorti du clone. */
function attendreFin(jobId, { timeoutMs = 120000, pasMs = 100 } = {}) {
  const id = Number(jobId);
  return new Promise((resolve) => {
    const debut = Date.now();
    const tick = () => {
      if (!active.has(id) && !queue.some((e) => e.jobId === id)) return resolve(true);
      if (Date.now() - debut > timeoutMs) return resolve(false);
      return setTimeout(tick, pasMs).unref();
    };
    tick();
  });
}
// Le job (actif ou en file) qui porte cette session de codage, s'il y en a un.
function jobEnCoursPour(taskId) {
  const id = Number(taskId);
  const porte = (e) => e && ['task', 'converge-session', 'reconcile'].includes(e.kind) && Number(e.taskId) === id;
  for (const [jobId, a] of active.entries()) if (porte(a.entry)) return { jobId, entry: a.entry, enFile: false };
  const q = queue.find(porte);
  return q ? { jobId: q.jobId, entry: q, enFile: true } : null;
}
// Le job (actif ou en file) qui porte cette session hors dépôt, s'il y en a un.
function jobLocalEnCoursPour(taskId) {
  const id = Number(taskId);
  const porte = (e) => e && e.kind === 'local' && Number(e.taskId) === id;
  for (const [jobId, a] of active.entries()) if (porte(a.entry)) return { jobId, entry: a.entry, enFile: false };
  const q = queue.find(porte);
  return q ? { jobId: q.jobId, entry: q, enFile: true } : null;
}
// Les questions libres portées par un job, actif ou en file : `question.status` ne dit pas qu'elles tournent.
function questionsEnCours() {
  const vues = new Map();
  for (const [jobId, a] of active.entries()) if (a.entry && a.entry.kind === 'ask') vues.set(Number(a.entry.taskId), { jobId, enFile: false });
  for (const q of queue) if (q.kind === 'ask' && !vues.has(Number(q.taskId))) vues.set(Number(q.taskId), { jobId: q.jobId, enFile: true });
  return vues;
}
/* LES UNITÉS DONT LE PLAN EST DÉJÀ APPROUVÉ, en attente de leur tour. « Approuver et coder » met un job
   en file ; l'unité reste « plan à approuver » jusqu'à ce que ce job l'atteigne — sur une session à
   plusieurs dossiers ou dépôts, chacun attend que le précédent ait fini. Sans ceci la carte gardait le
   bouton, et un second clic remettait le même travail en file. Lu dans la file et chez les jobs actifs :
   rien d'écrit, rien à nettoyer après un redémarrage (la file, elle, n'y survit pas). `kind` : 'local'
   (dossiers, `opts.approuver`) ou 'task' (cibles, action `approve-plan`). */
function approbationsEnFile(kind, taskId) {
  const id = Number(taskId);
  const out = new Set();
  const entrees = [...[...active.values()].map((a) => a.entry), ...queue];
  for (const e of entrees) {
    if (!e || Number(e.taskId) !== id || !e.opts) continue;
    if (kind === 'local' && e.kind === 'local' && e.opts.approuver) for (const x of e.opts.dirIds || []) out.add(Number(x));
    if (kind === 'task' && e.kind === 'task' && e.action === 'approve-plan') for (const x of e.opts.targetIds || []) out.add(Number(x));
  }
  return out;
}
/* Sort un job PRÉCIS de la file et le lance à côté de celui qui tourne. Refuse plutôt que
   d'avertir quand les deux touchent le même dépôt : un clone abîmé en cours de review ne
   se rattrape pas d'un clic, alors qu'attendre son tour, si. */
function startNow(jobId) {
  const i = queue.findIndex((e) => e.jobId === Number(jobId));
  if (i === -1) { const e = new Error(t('err.job-pas-en-attente')); e.code = 'BUSY'; throw e; }
  if (parallelBusy()) { const e = new Error(t('err.job-parallele-occupe', { max: MAX_RUNNING })); e.code = 'BUSY'; throw e; }
  const entry = queue[i];
  const clash = conflictsWithRunning(entry);
  if (clash.length) { const e = new Error(t('err.job-conflit', { ids: clash.join(', ') })); e.code = 'BUSY'; throw e; }
  queue.splice(i, 1);
  launch(entry, 'extra');
  return db.prepare('SELECT * FROM job WHERE id = ?').get(entry.jobId);
}
// Ajoute un job à la file (ne bloque jamais : s'exécute quand son tour vient).
function startJob(kind, mrIds = null, opts = {}) {
  let rows;
  if (mrIds) {
    // job ciblé sur une/des MR précises (bouton par ligne, re-review, modif)
    rows = mrIds.map(mrRowById).filter(Boolean);
    if (kind === 'rereview') rows = rows.filter((r) => r.status !== 'done');
  } else {
    // job global : toutes les MR à reviewer
    rows = mrsToReview();
  }
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES (?, 'queued', ?, 0, 'en file', ?)`).run(kind, rows.length, new Date().toISOString());
  const jobId = info.lastInsertRowid;
  // Un lot de review porte sur N MR : on ne désigne l'objet que s'il n'y en a qu'une.
  if (rows.length === 1) setJobTarget(jobId, 'mr', rows[0].id);
  rememberRetry(jobId, { fn: 'job', kind, mrIds, opts });
  queue.push({ jobId, rows, kind, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
// Ajoute une tâche à la file (action 'run' / 'followup' / 'push').
function startGitJob(payload) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('gitops', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  queue.push({ jobId, kind: 'gitops', payload });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
function clearTaskError(taskId, targetIds) {
  const now = new Date().toISOString();
  db.prepare("UPDATE task SET last_error = NULL, updated_at = ? WHERE id = ? AND status = 'error'").run(now, taskId);
  // Une relance CIBLÉE ne solde que les projets qu'elle va refaire : effacer l'erreur des
  // autres laisserait croire qu'ils ont été retraités.
  if (Array.isArray(targetIds) && targetIds.length) {
    const q = targetIds.map(() => '?').join(',');
    db.prepare(`UPDATE task_target SET last_error = NULL WHERE task_id = ? AND status = 'error' AND id IN (${q})`)
      .run(taskId, ...targetIds.map(Number));
  } else {
    db.prepare("UPDATE task_target SET last_error = NULL WHERE task_id = ? AND status = 'error'").run(taskId);
  }
}
function startVerifyJob(verificationId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('verify', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  // De quoi ce job s'occupe : sans ça, le journal d'activité affiche une ligne anonyme.
  setJobTarget(jobId, 'verification', verificationId);
  queue.push({ jobId, kind: 'verify', verificationId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* L'épreuve du vérificateur : un job à part, qui réserve le dépôt et le vérificateur (`jobKeys`). */
function startProbeJob(probeId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('probe', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'probe', probeId);
  queue.push({ jobId, kind: 'probe', probeId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* Les critères d'une MERGE REQUEST (lot 3) : son relevé ou sa lecture finale. Ceux d'une session passent par son job. */
function startCriteresMrJob(mrId, action, opts = {}) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('criteria', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'mr', mrId);
  queue.push({ jobId, kind: 'criteria', mrId, action, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* Un job de critères (actif ou en file) porte-t-il déjà cette MR ? Un second geste ne le double pas. `action` : ce job-là seulement. */
function jobCriteresPourMr(mrId, action = null) {
  const porte = (e) => e && e.kind === 'criteria' && Number(e.mrId) === Number(mrId) && (!action || e.action === action);
  for (const a of active.values()) if (porte(a.entry)) return true;
  return queue.some(porte);
}
/* Le rattrapage d'une période (Notes → Période) : la construction d'une fenêtre, depuis la
   forge et le clone. Un job, parce qu'il fetch dans les clones et paye des appels paginés. */
function startPeriodeJob(periodeId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('periode', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'periode', periodeId);
  rememberRetry(jobId, { fn: 'periode', periodeId });
  queue.push({ jobId, kind: 'periode', periodeId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* Le résumé IA d'une période : un appel, sur demande, aucun clone touché. */
function startPeriodeResumeJob(periodeId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('periode-resume', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'periode', periodeId);
  rememberRetry(jobId, { fn: 'periode-resume', periodeId });
  queue.push({ jobId, kind: 'periode-resume', periodeId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* « Chercher les habitudes » dans les constats : un appel, sur demande, aucun clone touché. */
function startHabitudesJob(runId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('habitudes', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'habitudes', runId);
  rememberRetry(jobId, { fn: 'habitudes', runId });
  queue.push({ jobId, kind: 'habitudes', runId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* L'essai à blanc d'une règle de review : un appel, sur demande, dans un worktree du clone de la merge request. */
function startEssaiRegleJob(trialId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('rule-trial', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'rule-trial', trialId);
  rememberRetry(jobId, { fn: 'rule-trial', trialId });
  queue.push({ jobId, kind: 'rule-trial', trialId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* L'avis de l'IA dans le fil d'une session d'équipe (`session/fil-ia.js`) : un appel en lecture seule, dans un
   dossier à lui. Sa cible est le FIL (`fil`), pas la session : la carte ne doit pas se dire « en cours », et la
   session peut tourner pendant qu'on demande. Pas de relance d'ici : on redemande depuis le fil. */
function startFilAvisJob(taskId, opts = {}) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('fil-avis', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'fil', taskId);
  queue.push({ jobId, kind: 'fil-avis', taskId: Number(taskId), opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
function startReconcileJob(taskId, opts = {}) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('reconcile', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'task', taskId);
  queue.push({ jobId, kind: 'reconcile', taskId, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* Qui ce job concerne-t-il. Écrit à la création plutôt que déduit après coup : la file, les
   relances et les promotions manipulent des jobs, pas des objets, et sans cette trace le journal
   d'activité ne peut dire que « job #42 » — ce qui n'apprend rien. */
function setJobTarget(jobId, kind, id) {
  if (!id) return;
  db.prepare('UPDATE job SET target_kind = ?, target_id = ? WHERE id = ?').run(kind, Number(id), jobId);
}
function startTaskJob(taskId, action = 'run', opts = {}) {
  /* Pousser n'efface pas l'erreur ; une lecture des critères ou un nouveau relevé (`laisserEtat`) non plus : ils
     laissent la session telle quelle, frise et détail de l'erreur compris. */
  if (action !== 'push' && action !== 'push-all' && action !== 'criteria-check' && !opts.laisserEtat) clearTaskError(taskId, opts.targetIds);
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('task', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'task', taskId);
  rememberRetry(jobId, { fn: 'task', taskId, action, opts });
  queue.push({ jobId, kind: 'task', taskId, action, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
// Lance une session « Codage hors dépôt » (dossiers locaux, sans git).
function startLocalJob(taskId, opts = {}) {
  const maintenant = new Date().toISOString();
  db.prepare("UPDATE local_task SET last_error = NULL, updated_at = ? WHERE id = ? AND status = 'error'").run(maintenant, taskId);
  db.prepare("UPDATE local_task_dir SET last_error = NULL WHERE task_id = ? AND status = 'error'").run(taskId);
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('local', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'local', taskId);
  rememberRetry(jobId, { fn: 'local', taskId, opts });
  queue.push({ jobId, kind: 'local', taskId, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* Lance une « Question libre » : ni dépôt, ni dossier, ni git. Elle passe quand même par la
   file — un appel d'agent coûte des minutes et des tokens, et le plafond de jobs simultanés
   vaut pour elle comme pour les autres. */
function startAskJob(questionId, opts = {}) {
  db.prepare("UPDATE question SET last_error = NULL, updated_at = ? WHERE id = ? AND status = 'error'")
    .run(new Date().toISOString(), questionId);
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('ask', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'ask', questionId);
  rememberRetry(jobId, { fn: 'ask', taskId: questionId, opts });
  queue.push({ jobId, kind: 'ask', taskId: questionId, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
/* « Demander à l'IA » une proposition de résolution pour TOUS les fichiers encore en conflit
   du merge, EN UN SEUL JOB — jamais un par fichier : l'agent doit voir l'ensemble avant de
   proposer quoi que ce soit (voir `session/mergeai.js`). */
function startMergeAiJob(mergeId) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('merge-ai', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'git_merge', mergeId);
  rememberRetry(jobId, { fn: 'merge-ai', mergeId });
  queue.push({ jobId, kind: 'merge-ai', mergeId });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
// Lance une boucle de convergence pour une MR (« Converger »).
function startConvergeJob(mrId, opts = {}) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('converge', 'queued', ?, 0, 'en file', ?)`).run(opts.maxPasses || 1, new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'mr', mrId);
  rememberRetry(jobId, { fn: 'converge', mrId, opts });
  queue.push({ jobId, kind: 'converge', mrId, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
// Lance une convergence de SESSION de dev (« Converger » du prompt à la MR convergée).
function startConvergeSessionJob(taskId, opts = {}) {
  const info = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
    VALUES ('converge-session', 'queued', 1, 0, 'en file', ?)`).run(new Date().toISOString());
  const jobId = info.lastInsertRowid;
  setJobTarget(jobId, 'task', taskId);
  rememberRetry(jobId, { fn: 'converge-session', taskId, opts });
  queue.push({ jobId, kind: 'converge-session', taskId, opts });
  setImmediate(pump);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(jobId);
}
// Stoppe TOUT : annule le job en cours (tue git/copilot) et vide la file d'attente.
/* Stop SANS argument : tout arrêter (comportement d'origine — c'est le bouton du panneau).
   Stop AVEC un id : n'arrêter que ce job, en laissant l'autre voie travailler. Il fallait
   les deux : avec deux jobs en cours, un Stop global qui tue le voisin serait une surprise
   désagréable, et un Stop qui n'arrête qu'un job laisserait la file repartir. */
/* Une vérification retirée de la file avant d'avoir tourné : sa ligne passerait sinon « en file » pour toujours
   (le Live, la carte la montreraient en cours). Même conclusion qu'une vérification coupée par un arrêt. */
function conclureVerifAnnulee(e, now) {
  // Son pendant pour une épreuve : `queued` → `stopped`, ses cassures non jouées en `skipped`.
  if (e.kind === 'probe' && e.probeId) { require('../verify/epreuve').conclureAnnulee(e.probeId); return; }
  /* Une lecture des critères retirée de la file — d'une MR (`criteria`) ou d'une session (`task` / `criteria-check`) :
     sa ligne ne reste pas « en file », sinon `enCours` refuserait toute nouvelle lecture jusqu'au redémarrage. */
  if ((e.kind === 'criteria' || (e.kind === 'task' && e.action === 'criteria-check')) && e.opts && e.opts.checkId) {
    db.prepare("UPDATE criteria_check SET status = 'stopped', finished_at = ? WHERE id = ? AND status IN ('queued','running')").run(now, e.opts.checkId);
    return;
  }
  if (e.kind !== 'verify' || !e.verificationId) return;
  db.prepare(`UPDATE verification SET status = 'error', verdict = 'verify_error', finished_at = ?
    WHERE id = ? AND status IN ('queued', 'running')`).run(now, e.verificationId);
}
function stopJob(jobId) {
  const now = new Date().toISOString();
  if (jobId != null) {
    const a = active.get(Number(jobId));
    if (!a) {
      const i = queue.findIndex((e) => e.jobId === Number(jobId));
      if (i === -1) { const err = new Error(t('err.job-introuvable')); err.code = 'BUSY'; throw err; }
      const [retire] = queue.splice(i, 1);
      conclureVerifAnnulee(retire, now);
      setJob(Number(jobId), { status: 'stopped', finished_at: now, message: t('job.msg.cancelled-queued') });
      notifierFinDeJob(jobId);
      return { ok: true, cancelledQueue: 1 };
    }
    proc.cancel(a.ctx);
    return { ok: true, cancelledQueue: 0 };
  }
  const pending = queue.splice(0); // retire les jobs en attente
  for (const p of pending) {
    conclureVerifAnnulee(p, now);
    setJob(p.jobId, { status: 'stopped', finished_at: now, message: t('job.msg.cancelled-queued') });
    notifierFinDeJob(p.jobId);
  }
  const hadRunning = active.size > 0 || !!activeJob();
  for (const a of active.values()) proc.cancel(a.ctx);
  if (!hadRunning && pending.length === 0) {
    const err = new Error('Aucun job en cours ni en attente.');
    err.code = 'BUSY';
    throw err;
  }
  return { ok: true, cancelledQueue: pending.length };
}
function isRunning() {
  return active.size > 0 || !!activeJob();
}

module.exports = {
  mainRunning, retryJob, runEntry, launch, pump, prochainLancable, attendreFin, jobEnCoursPour, jobLocalEnCoursPour, questionsEnCours, approbationsEnFile, startNow, startJob, startGitJob, clearTaskError, startVerifyJob, startProbeJob, startCriteresMrJob, jobCriteresPourMr, startReconcileJob, startPeriodeJob, startPeriodeResumeJob, startHabitudesJob, startEssaiRegleJob, startFilAvisJob, setJobTarget, startTaskJob, startLocalJob, startAskJob, startConvergeJob, startConvergeSessionJob, startMergeAiJob, stopJob, conclureVerifAnnulee, isRunning,
};
