'use strict';
/* Le rafraîchissement automatique des MR : un seul timer, qui ne se superpose pas aux découvertes.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const configModule = require('../data/config');
const { getConfig, updateConfig } = configModule;
const { decouvrir } = require('./lib/decouverte');

// Rafraîchissement automatique des MR : (re)démarre le timer selon la config.
// 0 = désactivé. Un seul timer actif à la fois ; ne se superpose pas aux découvertes.
let autoRefreshTimer = null;
let autoRefreshBusy = false;
function restartAutoRefresh() {
  if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
  const min = Number(getConfig().auto_refresh_minutes) || 0;
  if (min <= 0) { console.log(`[auto-refresh] ${require('../core/i18n').t('log.planif.desactive')}`); return; }
  autoRefreshTimer = setInterval(async () => {
    if (autoRefreshBusy) return; // évite le chevauchement si une découverte est déjà en cours
    autoRefreshBusy = true;
    try {
      const r = await decouvrir();
      console.log(`[auto-refresh] ${require('../core/i18n').t('log.planif.bilan', { found: r.found, created: r.created, updated: r.updated })}${r.errors && r.errors.length ? require('../core/i18n').t('log.planif.bilan-erreurs', { n: r.errors.length }) : ''}${r.auto_verify && r.auto_verify.lancees ? require('../core/i18n').t('log.planif.bilan-verifs', { n: r.auto_verify.lancees }) : ''}`);
    } catch (e) {
      console.error(`[auto-refresh] ${require('../core/i18n').t('log.planif.echec', { message: e.message })}`);
    } finally { autoRefreshBusy = false; }
  }, min * 60 * 1000);
  /* Le timer ne retient pas le processus : le serveur HTTP s'en charge, et un arrêt (tests,
     Ctrl-C) ne doit pas attendre le prochain tour. */
  if (autoRefreshTimer.unref) autoRefreshTimer.unref();
  console.log(`[auto-refresh] ${require('../core/i18n').t('log.planif.active', { min })}`);
}

function arreterAutoRefresh() { if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; } }

module.exports = { restartAutoRefresh, arreterAutoRefresh };
