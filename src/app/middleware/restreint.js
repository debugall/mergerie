'use strict';
/* LE MODE RESTREINT : CONSULTATION SEULE (secu_action_plan.md, P0).
 *
 * Une politique exigée mais absente, illisible, mal signée ou expirée ne laisse rien lancer : les
 * lectures passent, toute autre méthode répond 403 avec la raison — notes et todos comprises. La
 * liste est écrite à l'endroit : ce qui reste PERMIS, nommé un par un, plutôt que « tout ce qui
 * écrit sauf… », qui oublierait une route vitale.
 *
 * Monté après le coffre (ses formulaires sont traités avant d'arriver ici) et après `corps`, pour
 * lire le contenu d'un `PUT /api/config` qui ne change que la langue. */
const { app } = require('../app');
const politique = require('../../core/politique');
const { t } = require('../../core/i18n');

const LECTURES = new Set(['GET', 'HEAD', 'OPTIONS']);
/* Sans elles le poste serait bloqué : le coffre se déverrouille et se verrouille, l'accès se pose. */
const TOUJOURS = new Set([
  'POST /api/coffre/verrouiller',
  'POST /api/coffre/ressaisir-vu',
]);

function permise(req) {
  if (LECTURES.has(req.method)) return true;
  if (TOUJOURS.has(`${req.method} ${req.path}`)) return true;
  // La langue seule : le reste de la configuration ne bouge pas en mode restreint.
  if (req.method === 'PUT' && req.path === '/api/config') {
    const cles = Object.keys(req.body || {});
    return cles.length === 1 && cles[0] === 'language';
  }
  return false;
}

app.use((req, res, next) => {
  if (!politique.restreint() || permise(req)) return next();
  const e = politique.etat();
  politique.signalerRefus('restreint', { route: `${req.method} ${req.path}`, raison: e.raison });
  return res.status(403).json({ error: t('err.politique.restreint', { reason: t(`err.politique.raison.${e.raison}`) }), code: 'POLITIQUE_RESTREINT', raison: e.raison });
});

module.exports = { permise, TOUJOURS };
