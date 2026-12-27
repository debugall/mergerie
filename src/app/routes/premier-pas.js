'use strict';
/* Le premier pas de l'assistant de démarrage : reconnaître une adresse collée, et faire entrer UNE merge request
   pour la relire tout de suite. Le reste du parcours passe par les routes qui existent déjà (réglages, dépôts,
   sessions) : un seul chemin pour enregistrer un jeton ou suivre un dépôt. */
const { app } = require('../app');
const db = require('../../db');
const { getConfig } = require('../../data/config');
const { t } = require('../../core/i18n');
const forge = require('../../forge');
const jobs = require('../../jobs');
const discover = require('../../notes/discover');
const { repoById, wrap } = require('../http');
const premierPas = require('../lib/premier-pas');
const jira = require('../../integrations/jira');

app.post('/api/premier-pas/reconnaitre', wrap((req, res) => {
  res.json(premierPas.etat((req.body || {}).adresse));
}));

/* Le ticket collé : son titre, et la consigne de la session — le texte de Jira y est balisé comme donnée. */
app.post('/api/premier-pas/ticket', wrap(async (req, res) => {
  const key = String((req.body || {}).key || '').trim().toUpperCase();
  const cfg = getConfig();
  if (!jira.isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const issue = await jira.fetchIssue(cfg, key);
  res.json({ key: issue.key, summary: issue.summary, prompt: premierPas.consigneDuTicket(issue) });
}));

/* UNE merge request, par son numéro, sur un dépôt suivi : lue à la forge, rangée comme la découverte l'aurait
   rangée, et relue si elle attend sa review. Déjà relue, on rend son id — l'écran ouvre le rapport. */
app.post('/api/premier-pas/mr', wrap(async (req, res) => {
  const repo = repoById(Number((req.body || {}).repo_id));
  if (!repo) throw new Error(t('err.depot-introuvable'));
  const iid = Number((req.body || {}).iid);
  if (!Number.isInteger(iid) || iid <= 0) throw Object.assign(new Error(t('err.premier-pas.mr-invalide')), { status: 400 });
  const m = await forge.clientFor(repo).getMergeRequest(getConfig(), repo.project, iid);
  if (!m || !m.iid) throw Object.assign(new Error(t('err.premier-pas.mr-introuvable', { iid, project: repo.project })), { status: 404 });
  const id = await discover.upsertMrFromApi(repo.id, m);
  const mr = db.prepare('SELECT id, iid, status, title FROM mr WHERE id = ?').get(id);
  const job = mr.status === 'to_review' ? jobs.startJob('review', [mr.id]) : null;
  res.json({ mr, job });
}));
