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
  let verifBloque = null;
  try { verifBloque = require('../../verify/isolation').blocage(); } catch { /* sonde impossible : le run le dira */ }
  /* P8 : le coffre exigé mais absent (le bandeau le dit, une fois pour toutes les intégrations), et l'état des jetons
     de forge — lu en cache ; relu sur la forge une fois par jour au plus, sans faire attendre cette réponse. */
  const coffre = require('../../data/coffre');
  const jetons = require('../../data/jetons');
  let etatJetons = [];
  try { etatJetons = jetons.etat(); if (jetons.perime()) jetons.rafraichir().catch(() => {}); } catch { /* base pas prête */ }
  res.json({
    ...e, imposes: politique.imposes(), ecarts, agent_bloque: agentBloque, verifs_auto_interdites: politique.verifsAutoInterdites(), verif_bloque: verifBloque,
    coffre_requis: coffre.coffreRequis(), jetons: etatJetons,
  });
}));
