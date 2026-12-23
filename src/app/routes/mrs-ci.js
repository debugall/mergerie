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

/* UN JOB DE CETTE MERGE REQUEST, PAS DU PROJET. Un id de job n'est qu'un nombre : sans ce contrôle, la page pouvait
   lire le journal ou relancer n'importe quel job du projet (une autre branche, `main`). On relit le détail de la
   MR à l'instant et l'on exige que le job y soit — et, pour un geste, qu'il le permette. Un appel de plus, au clic. */
async function jobDeLaMr(client, cfg, mr, job, nom = null) {
  const d = await client.pipelineDetail(cfg, mr.project, mr.iid, mr.current_sha);
  const cible = (d.jobs || []).find((j) => j.id === String(job));
  if (!cible) throw new Error(t('err.ci-job-hors-mr'));
  if (nom && !(cible.gestes || []).includes(nom)) throw new Error(t('err.ci-geste-impossible', { name: cible.name }));
  if (!nom && !cible.logs) throw new Error(t('err.ci-job-hors-mr'));
  return cible;
}

/* UN NOUVEAU PIPELINE NE PART QUE POUR UNE MR DU PROJET LUI-MÊME. Celle d'un fork a sa branche dans le fork : lancer
   « sur `source_branch` » dans le projet cible prendrait une branche homonyme d'ici — un autre code, peut-être posé
   exprès. Origine inconnue (`is_fork` NULL, une ligne d'avant la colonne) : refusé aussi, la découverte suivante
   la renseigne. Relancer ou annuler les jobs du pipeline DE la MR reste permis : ils lui sont attachés. */
const surSonProjet = (mr) => mr.is_fork === 0;

function mrOu404(req) {
  const mr = mrById(Number(req.params.id));
  if (!mr) throw new Error(t('err.mr-introuvable'));
  return mr;
}

app.get('/api/mrs/:id/ci', wrap(async (req, res) => {
  const mr = mrOu404(req);
  if (demoMode.isDemo()) return res.json(demoCi.detail(mr));   // les gestes simulés y sont relus (`demoCi.geste`)
  const d = await forge.clientFor(mr).pipelineDetail(getConfig(), mr.project, mr.iid, mr.current_sha);
  if (!surSonProjet(mr)) { d.gestes = (d.gestes || []).filter((g) => g !== 'nouveau'); d.fork = true; }
  res.json(d);
}));

/* LES GESTES : relancer, annuler, lancer un job manuel, un nouveau pipeline sur la branche de la merge request.
   Des écritures sur la forge, qui consomment ses runners : l'écran les demande un par un, au clic. La branche est
   celle de la MR en base, jamais un paramètre ; un id de job n'est qu'un nombre ; un refus de droits est traduit
   en ce qu'il faut au jeton. */
const GESTES_JOB = { relancer: 'relancerJob', annuler: 'annulerJob', lancer: 'lancerJob' };
const GESTES_PIPELINE = { 'relancer-echecs': 'relancerEchecs', annuler: 'annulerPipeline' };
const CLE_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/;

function variablesDe(liste) {
  if (liste == null) return [];
  if (!Array.isArray(liste) || liste.length > 50) throw new Error(t('err.ci-variables'));
  return liste.map((v) => {
    const key = String((v && v.key) || '').trim();
    const value = String((v && v.value) == null ? '' : v.value);
    if (!CLE_VARIABLE.test(key) || value.length > 10000) throw new Error(t('err.ci-variables'));
    return { key, value };
  });
}

async function geste(mr, faire) {
  try { return await faire(); }
  catch (e) {
    const m = String((e && e.message) || e);
    const gh = forge.forgeOf(mr) === 'github';
    if (/\b(401|403)\b/.test(m)) throw new Error(t(gh ? 'err.ci-droits-github' : 'err.ci-droits-gitlab', { detail: m }));
    if (gh && /\b422\b/.test(m) && /workflow_dispatch/i.test(m)) throw new Error(t('err.ci-sans-dispatch'));
    throw e;
  }
}

app.post('/api/mrs/:id/ci/action', wrap(async (req, res) => {
  const mr = mrOu404(req);
  const { geste: nom, job } = req.body || {};
  const fonction = job != null ? GESTES_JOB[nom] : GESTES_PIPELINE[nom];
  if (!fonction) throw new Error(t('err.ci-geste-inconnu'));
  if (job != null && !/^\d{1,20}$/.test(String(job))) throw new Error(t('err.ci-job-invalide'));
  if (job != null && forge.forgeOf(mr) === 'github' && (nom === 'annuler' || nom === 'lancer')) throw new Error(t('err.ci-geste-github'));
  if (demoMode.isDemo()) return res.json(demoCi.geste(mr, nom, job));
  const client = forge.clientFor(mr);
  const cfg = getConfig();
  if (job != null) await geste(mr, () => jobDeLaMr(client, cfg, mr, job, nom));
  const r = await geste(mr, () => (job != null ? client[fonction](cfg, mr.project, String(job)) : client[fonction](cfg, mr.project, mr.iid, mr.current_sha)));
  res.json({ ok: true, n: (r && r.n) || 1 });
}));

app.get('/api/mrs/:id/ci/workflows', wrap(async (req, res) => {
  const mr = mrOu404(req);
  if (demoMode.isDemo()) return res.json({ workflows: forge.forgeOf(mr) === 'github' ? demoCi.workflows() : null });
  res.json({ workflows: await geste(mr, () => forge.clientFor(mr).listerWorkflows(getConfig(), mr.project)) });
}));

app.post('/api/mrs/:id/ci/run', wrap(async (req, res) => {
  const mr = mrOu404(req);
  if (!mr.source_branch) throw new Error(t('err.ci-sans-branche'));
  if (!demoMode.isDemo() && !surSonProjet(mr)) throw new Error(t('err.ci-fork'));
  const variables = variablesDe((req.body || {}).variables);
  const workflow = (req.body || {}).workflow;
  if (demoMode.isDemo()) return res.json(demoCi.geste(mr, 'nouveau'));
  const r = await geste(mr, () => forge.clientFor(mr).lancerPipeline(getConfig(), mr.project, mr.source_branch, { variables, workflow }));
  res.json({ ok: true, url: (r && r.url) || null });
}));

app.get('/api/mrs/:id/ci/jobs/:job/log', wrap(async (req, res) => {
  const mr = mrOu404(req);
  const job = String(req.params.job || '');
  if (!/^\d{1,20}$/.test(job)) throw new Error(t('err.ci-job-invalide'));
  const cfg = getConfig();
  let brut;
  if (demoMode.isDemo()) brut = demoCi.journal(mr, job);
  else {
    const client = forge.clientFor(mr);
    await jobDeLaMr(client, cfg, mr, job);
    brut = await client.jobLog(cfg, mr.project, job);
  }
  res.json(nettoyerJournal(brut, { masques: masquesConfig(cfg) }));
}));
