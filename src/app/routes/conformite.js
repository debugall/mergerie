'use strict';
/* L'état de conformité du poste (secu_action_plan.md, P6) : lu par l'outillage de la DSI, derrière le jeton
   local comme toute l'API. Aucun secret : des états et des versions (`agent/etat-conformite.js`). */
const { app } = require('../app');
const etatConformite = require('../../agent/etat-conformite');
const { wrap } = require('../http');

app.get('/api/conformite', wrap((req, res) => res.json(etatConformite.etat({ port: req.socket && req.socket.localPort }))));
