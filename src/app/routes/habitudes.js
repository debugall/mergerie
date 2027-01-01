'use strict';
/* « Chercher les habitudes » (Statistiques → Qualité) : lire la dernière recherche, en lancer une. */
const { app } = require('../app');
const db = require('../../db');
const { t } = require('../../core/i18n');
const jobs = require('../../jobs');
const habitudes = require('../../review/habitudes');
const { wrap } = require('../http');

/* Le dernier job de cette portée : sa cible est la ligne `habitude_run`. */
const dernierJob = (projet) => db.prepare(`SELECT j.id, j.status, j.message FROM job j JOIN habitude_run h ON h.id = j.target_id
  WHERE j.kind = 'habitudes' AND j.target_kind = 'habitudes' AND h.project = ? ORDER BY j.id DESC LIMIT 1`).get(projet) || null;
const enCours = (job) => !!job && ['queued', 'running'].includes(job.status);

app.get('/api/habitudes', wrap((req, res) => {
  const projet = String(req.query.project || '').trim();
  const job = dernierJob(projet);
  res.json({ ...habitudes.etat(projet), job, running: enCours(job) });
}));
/* Ce qui partira, pour la fenêtre de confirmation. */
app.get('/api/habitudes/prompt', wrap((req, res) => {
  res.json(habitudes.apercu(String(req.query.project || '').trim()));
}));
app.post('/api/habitudes', wrap((req, res) => {
  const projet = String((req.body || {}).project || '').trim();
  const job = dernierJob(projet);
  if (enCours(job)) { res.json({ job }); return; }   // un second clic, un second onglet : un seul appel payé
  if (!habitudes.etat(projet).enough) throw new Error(t('err.habits.not-enough', { n: habitudes.SEUIL }));
  const consigne = habitudes.lireConsigne((req.body || {}).consigne);
  res.json({ job: jobs.startHabitudesJob(habitudes.creer(projet, consigne)) });
}));
