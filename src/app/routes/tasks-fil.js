'use strict';
/* La session d'équipe (`session-equipe.md`) : ouvrir la discussion, écrire dans le fil, laisser la main.
   Du HTTP seulement — les règles vivent dans `session/fil.js`. */
const { app } = require('../app');
const { t } = require('../../core/i18n');
const { wrap } = require('../http');
const store = require('../../data/store');
const datasync = require('../../data/datasync');
const fil = require('../../session/fil');
const filIa = require('../../session/fil-ia');
const jobs = require('../../jobs');
const { basculerPartage, exigerProprietaire } = require('../lib/partage');
const { taskById } = require('../lib/sessions');

function tache(req) {
  const t2 = taskById(Number(req.params.id));
  if (!t2) throw Object.assign(new Error(t('err.session-introuvable')), { status: 404 });
  return t2;
}
/* UN MESSAGE PART TOUT DE SUITE. La synchro ordinaire attend sa cadence (30 s par défaut) : écrire puis attendre
   une demi-minute que l'autre le voie tuerait la conversation. On écoule les fichiers, puis on lance un tour sans
   l'attendre — la réponse de la route ne dépend pas du réseau. */
function partir() {
  store.ecouler();
  if (!datasync.estConfigure()) return;
  Promise.resolve().then(() => datasync.commiter()).then(() => datasync.tour()).catch(() => { /* le prochain tour le reprendra */ });
}

app.get('/api/tasks/:id/fil', wrap((req, res) => { res.json(fil.de(tache(req))); }));

/* Ouvrir la discussion : à l'auteur de la session. Discuter, c'est partager — la session part si elle ne l'était pas. */
app.post('/api/tasks/:id/discussion', wrap((req, res) => {
  const t2 = tache(req);
  exigerProprietaire('task', t2);
  fil.ouvrir(t2.id, { participants: (req.body || {}).participants });
  if (!t2.shared) basculerPartage('task', 'task', t2, 1);
  partir();
  res.json({ ok: true, fil: fil.de(taskById(t2.id)) });
}));

/* Écrire : toute l'équipe le peut, sur la session de n'importe qui — c'est le seul geste qu'on fait sur la session
   d'un autre. Un message n'agit sur rien : l'auteur le lit et décide. */
app.post('/api/tasks/:id/fil', wrap((req, res) => {
  const t2 = tache(req);
  fil.ecrire(t2.id, { kind: (req.body || {}).kind, body: (req.body || {}).body });
  partir();
  res.json({ ok: true, fil: fil.de(taskById(t2.id)) });
}));

/* « Demander l'avis de l'équipe » sur l'étape en cours (`note` : le mot), et clore la demande : à l'auteur. */
app.post('/api/tasks/:id/avis', wrap((req, res) => {
  const t2 = tache(req);
  exigerProprietaire('task', t2);
  fil.demanderAvis(t2.id, { note: (req.body || {}).note });
  partir();
  res.json({ ok: true, fil: fil.de(taskById(t2.id)) });
}));
app.delete('/api/tasks/:id/avis', wrap((req, res) => {
  const t2 = tache(req);
  exigerProprietaire('task', t2);
  fil.cloreAvis(t2.id);
  partir();
  res.json({ ok: true, fil: fil.de(taskById(t2.id)) });
}));

/* « Demander l'avis de l'IA » : TOUTE l'équipe le peut, chacun sur son poste et avec son agent. Un job — la réponse
   entre dans le fil quand elle arrive ; une seule demande à la fois par session, d'ici. */
app.post('/api/tasks/:id/fil/ia', wrap((req, res) => {
  const t2 = tache(req);
  filIa.exiger(t2.id);
  if (fil.de(t2).ia.en_cours) throw Object.assign(new Error(t('err.fil.ia-en-cours')), { status: 409 });
  const job = jobs.startFilAvisJob(t2.id, { question: String((req.body || {}).question || '').trim().slice(0, filIa.QUESTION_MAX) });
  res.json({ ok: true, job, fil: fil.de(taskById(t2.id)) });
}));

/* « Laisser la main » à qui a repris la session (`a`), ou la reprendre (`a` vide) : à son auteur. */
app.post('/api/tasks/:id/main', wrap((req, res) => {
  const t2 = tache(req);
  exigerProprietaire('task', t2);
  fil.laisserMain(t2.id, (req.body || {}).a);
  partir();
  res.json({ ok: true, task: taskById(t2.id) });
}));
