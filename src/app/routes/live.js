'use strict';
/* Le mode Live : HTTP seulement — l'état dans `jobs/live.js`. La prochaine découverte des merge
   requests s'ajoute ici : elle vit dans la couche app (`lib/decouverte`). */
const { app } = require('../app');
const live = require('../../jobs/live');
const liveJeux = require('../../jobs/live-jeux');
const { getConfig } = require('../../data/config');
const { derniereDecouverteA } = require('../lib/decouverte');
const { wrap } = require('../http');

app.get('/api/live', wrap((req, res) => {
  res.json(live.direct());
}));

app.get('/api/live/veille', wrap((req, res) => {
  res.json({
    ...live.veille({ frais: req.query.fresh === '1' }),
    decouverte: { derniere_at: derniereDecouverteA() || null, minutes: Number(getConfig().auto_refresh_minutes) || 0 },
  });
}));

/* Le mini-jeu : une nouvelle donne à chaque lecture (l'écran la relit avec la veille). */
app.get('/api/live/jeux', wrap((req, res) => {
  res.json(liveJeux.jeux());
}));
