'use strict';
/* LA FILE DE JOBS, vue de l'extérieur : `require('../jobs')` rend la même interface que l'ancien
   jobs.js d'une seule pièce. Dedans, trois modules et un exécutant par sorte de job
   (réorganisation de src/ par couches) :
   — `file.js` : l'état de la file, le journal, les clés de conflit, le registre des exécutants ;
   — `ordonnanceur.js` : lancer, promouvoir, arrêter, rejouer, et les `start…Job` ;
   — `apres-session.js` : ce qui s'enchaîne quand une session finit ;
   — `runners/<sorte>.js` : l'exécutant d'une sorte de job, inscrit dans le registre au chargement.
   Charger les exécutants ICI est ce qui les inscrit : un exécutant absent de cette liste ne
   tournerait jamais, et `startJob` échouerait sur « RUNNERS[kind] is not a function ». */
const { startVerifyJob, startProbeJob, startCriteresMrJob, jobCriteresPourMr, startJob, startTaskJob, startGitJob, startConvergeJob, startConvergeSessionJob, startLocalJob, startAskJob, startReconcileJob, startMergeAiJob, startPeriodeJob, startPeriodeResumeJob, startHabitudesJob, startEssaiRegleJob, startFilAvisJob, startNow, stopJob, isRunning, retryJob, attendreFin, jobEnCoursPour, jobLocalEnCoursPour, approbationsEnFile } = require('./ordonnanceur');
const { verifyBloquePar, currentJob, activeJob, runningJobs, queuedJobs, queueCount, parallelBusy, runningCount, MAX_RUNNING, jobKeys, keysClash, canRetry, jobTargets, runningTargets, raisonAttente } = require('./file');
const { forcerFin, jobsFiges } = require('./forcer');
const { preparerVerificationApres } = require('./apres-session');
const { verifierPour, appliquerModes, creerVerification, ciblesDepuisBranches, origineDe } = require('./verifications');
const planVerif = require('./plan-verif');
/* Lancer plus tard : la date d'une session ou d'un suivi, et le tick qui l'honore. */
const programmation = require('./programmation');
/* Les sessions récurrentes : un modèle, un horaire, une session neuve à chaque échéance. */
const recurrences = require('./recurrences');
require('./runners/review');
require('./runners/task');
require('./runners/converge');
require('./runners/converge-session');
require('./runners/local');
require('./runners/ask');
require('./runners/gitops');
require('./runners/plugin');
require('./runners/reconcile');
require('./runners/verify');
require('./runners/epreuve');
require('./runners/criteres');
require('./runners/merge-ai');
require('./runners/periode');
require('./runners/habitudes');
require('./runners/essai-regle');
require('./runners/fil-avis');

const { envoyerSuivisUnites, rejouerSuivisEchoues } = require('./suivis-unites');

module.exports = {
  forcerFin, jobsFiges,
  envoyerSuivisUnites, rejouerSuivisEchoues,
  startVerifyJob, startProbeJob, startCriteresMrJob, jobCriteresPourMr, verifyBloquePar, preparerVerificationApres,
  verifierPour, appliquerModes, creerVerification, ciblesDepuisBranches, origineDe, planVerif,
  startJob, startTaskJob, startGitJob, startConvergeJob, startConvergeSessionJob,
  startLocalJob, startAskJob, startReconcileJob, startMergeAiJob, startPeriodeJob, startPeriodeResumeJob, startHabitudesJob, startEssaiRegleJob, startFilAvisJob, startNow, stopJob, currentJob, activeJob, runningJobs, queuedJobs, isRunning,
  queueCount, parallelBusy, runningCount, MAX_RUNNING, jobKeys, keysClash, retryJob, canRetry, raisonAttente,
  jobTargets, runningTargets, programmation, recurrences, attendreFin, jobEnCoursPour, jobLocalEnCoursPour, approbationsEnFile,
};
