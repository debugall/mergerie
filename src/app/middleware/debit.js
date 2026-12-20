'use strict';
/* LES LIMITES DE DÉBIT DE L'API (secu_action_plan.md, P7, action 6) — seulement sous `reseau.debit`.
 *
 * Ce qui compte : les ÉCRITURES (POST, PUT, PATCH, DELETE) et les JOBS qu'elles lancent, par minute glissante, pour
 * ce poste (un seul utilisateur : pas de compteur par client). Jamais les lectures : l'interface interroge le
 * serveur sans arrêt (statut, cartes rechargées toutes les 1,5 s, mode Live), et les compter ferait des 429 qu'on
 * prendrait pour des bugs. Un lancement se compte en relisant le dernier identifiant de job avant et après la
 * requête : aucune route n'a à se déclarer. Ce qui garde le poste ouvert (verrouiller le coffre) ne compte pas.
 *
 * Monté après le jeton local et le mode restreint : une requête refusée là ne coûte rien ici. */
const { app } = require('../app');
const politique = require('../../core/politique');
const { t } = require('../../core/i18n');
const { TOUJOURS } = require('./restreint');

const MUTANTES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const FENETRE_MS = 60_000;
const ecritures = [];
const lancements = [];

const reglage = () => (politique.appliquee() ? politique.parametre('reseau', 'debit') || null : null);
const purger = (l, maintenant) => { while (l.length && maintenant - l[0] >= FENETRE_MS) l.shift(); };
const dernierJob = () => { try { return require('../../db').prepare('SELECT MAX(id) AS n FROM job').get().n || 0; } catch { return 0; } };

function refuser(res, quoi, n, liste, maintenant) {
  const s = Math.max(1, Math.ceil((FENETRE_MS - (maintenant - liste[0])) / 1000));
  politique.signalerRefus('debit', { quoi, n });
  res.setHeader('Retry-After', String(s));
  return res.status(429).json({ error: t('err.politique.debit', { quoi: t(`err.politique.debit.${quoi}`), n, s }), code: 'POLITIQUE_DEBIT', quoi });
}

app.use((req, res, next) => {
  const r = reglage();
  if (!r || !MUTANTES.has(req.method) || TOUJOURS.has(`${req.method} ${req.path}`)) return next();
  const maintenant = Date.now();
  purger(ecritures, maintenant);
  purger(lancements, maintenant);
  if (r.ecritures_minute && ecritures.length >= r.ecritures_minute) return refuser(res, 'ecritures', r.ecritures_minute, ecritures, maintenant);
  if (r.lancements_minute && lancements.length >= r.lancements_minute) return refuser(res, 'lancements', r.lancements_minute, lancements, maintenant);
  ecritures.push(maintenant);
  if (r.lancements_minute) {
    const avant = dernierJob();
    res.on('finish', () => {
      const n = dernierJob() - avant;
      for (let i = 0; i < n; i++) lancements.push(Date.now());
    });
  }
  return next();
});

/** Pour les tests : repartir de zéro. */
const oublier = () => { ecritures.length = 0; lancements.length = 0; };

module.exports = { oublier, FENETRE_MS };
