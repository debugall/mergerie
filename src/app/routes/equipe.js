'use strict';
/* L'équipe : la ligne d'invitation, le message qui accompagne un rapport de review, et le bilan par dépôt
   (`notes/equipe.js`). Rien n'est envoyé d'ici : l'écran copie le texte, la personne l'envoie. */
const { app } = require('../app');
const { getConfig } = require('../../data/config');
const { t } = require('../../core/i18n');
const equipe = require('../../notes/equipe');
const { wrap } = require('../http');

app.get('/api/equipe/invitation', wrap((req, res) => {
  res.json(equipe.invitation(getConfig()));
}));

app.get('/api/equipe/bilan', wrap((req, res) => {
  const cfg = getConfig();
  res.json(equipe.bilan({ jours: req.query.jours, staleDays: cfg.stale_mr_days }));
}));

app.get('/api/mrs/:id/invitation', wrap((req, res) => {
  const m = equipe.messageRapport(Number(req.params.id), getConfig());
  if (!m) throw Object.assign(new Error(t('err.review.no-report')), { status: 404 });
  res.json(m);
}));
