'use strict';
/* LA CI DE LA FORGE D'UNE MERGE REQUEST, en détail : le badge « CI » d'une carte s'ouvre sur les jobs du dernier
   pipeline (GitLab) ou les check-runs de la tête (GitHub), puis sur le journal d'un job. Tout est lu à la demande,
   jamais dans le rafraîchissement de la liste. Le journal est nettoyé (couleurs, sections, horodatages), borné
   par la fin et masqué (`forge/journal-ci.js`). */
const { app } = require('../app');
const { getConfig } = require('../../data/config');
const forge = require('../../forge');
const { nettoyerJournal } = require('../../forge/journal-ci');
const demoMode = require('../../demo/mode');
const demoCi = require('../../demo/ci');
const { t } = require('../../core/i18n');
const { mrById, wrap } = require('../http');

// Les jetons de ce poste : jamais dans un journal affiché, même si un script les a imprimés.
const masquesConfig = (cfg) => Object.entries(cfg || {})
  .filter(([k, v]) => /token|secret|password|pass$/i.test(k) && typeof v === 'string' && v.length >= 8).map(([, v]) => v);

function mrOu404(req) {
  const mr = mrById(Number(req.params.id));
  if (!mr) throw new Error(t('err.mr-introuvable'));
  return mr;
}

app.get('/api/mrs/:id/ci', wrap(async (req, res) => {
  const mr = mrOu404(req);
  if (demoMode.isDemo()) return res.json(demoCi.detail(mr));
  res.json(await forge.clientFor(mr).pipelineDetail(getConfig(), mr.project, mr.iid, mr.current_sha));
}));

app.get('/api/mrs/:id/ci/jobs/:job/log', wrap(async (req, res) => {
  const mr = mrOu404(req);
  const job = String(req.params.job || '');
  if (!/^\d{1,20}$/.test(job)) throw new Error(t('err.ci-job-invalide'));
  const cfg = getConfig();
  const brut = demoMode.isDemo() ? demoCi.journal(mr, job) : await forge.clientFor(mr).jobLog(cfg, mr.project, job);
  res.json(nettoyerJournal(brut, { masques: masquesConfig(cfg) }));
}));
