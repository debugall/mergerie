'use strict';
/* La politique de l'organisation, vue de l'écran : son état, sa version, d'où elle vient, ce qu'elle
   impose et les écarts entre la base et elle. Lecture seule — aucune route ne la relit ni ne la
   change : c'est le fichier déposé par la DSI qui décide. */
const { app } = require('../app');
const politique = require('../../core/politique');
const configModule = require('../../data/config');
const { wrap } = require('../http');

app.get('/api/politique', wrap((req, res) => {
  const e = politique.etat();
  let ecarts = [];
  try { ecarts = configModule.ecartsPolitique(); } catch { /* base pas prête */ }
  let agentBloque = null;
  try { agentBloque = require('../../agent/copilot').blocageAgent(); } catch { /* base pas prête */ }
  res.json({ ...e, imposes: politique.imposes(), ecarts, agent_bloque: agentBloque });
}));
