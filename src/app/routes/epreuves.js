'use strict';
/* L'épreuve du vérificateur : éligibilité et lancement depuis une merge request, détail, écarter une cassure non
   détectée. HTTP seulement — la logique vit dans `verify/epreuve.js`. L'arrêt passe par la route des jobs. Aucune route
   ne groupe, ne trie ni ne filtre par personne. */
const { app } = require('../app');
const { wrap, mrById } = require('../http');
const { getConfig } = require('../../data/config');
const epreuve = require('../../verify/epreuve');
const { startProbeJob } = require('../../jobs');
const { t } = require('../../core/i18n');

const mrOu404 = (id) => {
  const mr = mrById(id);
  if (!mr) throw Object.assign(new Error(t('err.probe.mr-introuvable')), { status: 404 });
  return mr;
};

app.get('/api/mrs/:id/probe', wrap(async (req, res) => {
  const mr = mrOu404(req.params.id);
  const el = await epreuve.eligibilite(mr.id, { cfg: getConfig() });
  res.json({
    ok: el.ok, raison: el.raison, detail: el.detail || '',
    verifiers: el.tous.map((v) => ({ id: v.id, name: v.name, mode: v.mode, workdir: v.workdir, verification_id: v.verification_id,
      duree_ms: v.duree_ms, estimation_ms: v.estimation_ms, plafond_ms: v.plafond_ms, raison: v.raison })),
    probe_max: Math.min(10, Math.max(1, parseInt(getConfig().probe_max, 10) || 4)),
    last: epreuve.derniere(mr.id),
  });
}));

app.post('/api/mrs/:id/probe', wrap(async (req, res) => {
  const mr = mrOu404(req.params.id);
  const probe = await epreuve.creer(mr.id, req.body && req.body.verifier_id, getConfig());
  const job = startProbeJob(probe.id);
  res.json({ probe, job_id: job.id });
}));

app.get('/api/probes/:id', wrap((req, res) => {
  const v = epreuve.vue(req.params.id);
  if (!v) throw Object.assign(new Error(t('err.probe.introuvable')), { status: 404 });
  res.json(v);
}));

app.post('/api/probes/items/:id/dismiss', wrap((req, res) => {
  res.json(epreuve.ecarter(req.params.id, req.body && req.body.reason));
}));

app.delete('/api/probes/dismissals/:id', wrap((req, res) => {
  res.json(epreuve.annulerEcart(req.params.id));
}));
