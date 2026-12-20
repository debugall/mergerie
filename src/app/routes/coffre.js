'use strict';
/* Le coffre des jetons, vu de Réglages → Sécurité : son état, l'activer, le désactiver, changer le mot de
   passe maître, verrouiller, la 2FA. Déverrouiller et réinitialiser ne sont pas ici : verrouillé, l'API
   est fermée, et la page de connexion poste ses formulaires à `app/middleware/coffre.js`. */
const { app } = require('../app');
const coffre = require('../../data/coffre');
const { wrap } = require('../http');

const corps = (req) => req.body || {};
app.get('/api/coffre', wrap((req, res) => res.json({ ...coffre.etat(), min: coffre.MDP_MIN })));
/* Lire l'état ne l'acquitte pas : l'onglet Sécurité, rouvert au démarrage, le lit aussi. */
app.post('/api/coffre/ressaisir-vu', wrap((req, res) => { coffre.acquitterRessaisir(); res.json(coffre.etat()); }));
app.post('/api/coffre/activer', wrap((req, res) => res.json(coffre.activer(corps(req).mdp, corps(req).confirmation))));
app.post('/api/coffre/desactiver', wrap((req, res) => res.json(coffre.desactiver(corps(req).mdp))));
app.post('/api/coffre/mot-de-passe', wrap((req, res) => res.json(coffre.changerMotDePasse(corps(req).ancien, corps(req).nouveau, corps(req).confirmation))));
app.post('/api/coffre/verrouiller', wrap((req, res) => res.json(coffre.verrouiller())));
app.post('/api/coffre/totp/preparer', wrap((req, res) => res.json(coffre.preparerTotp())));
app.post('/api/coffre/totp/activer', wrap((req, res) => res.json(coffre.activerTotp(corps(req).code))));
/* « OUBLIER CE POSTE » (P8) : refusé pendant un job — un agent en cours verrait ses blocs rejetés, le secret de ses
   nonces effacé. Le jeton local est renouvelé ensuite : les onglets ouverts rechargent, l'écran l'a dit. */
app.post('/api/securite/oublier', wrap((req, res) => {
  const jobs = require('../../jobs');
  if (jobs.runningJobs().length || jobs.queuedJobs().length) {
    throw Object.assign(new Error(require('../../core/i18n').t('err.politique.oubli-job')), { status: 409, code: 'OUBLI_JOB' });
  }
  const r = require('../../data/oubli').oublier(corps(req).phrase);
  const jetonlocal = require('../../core/jetonlocal');
  jetonlocal.arreterRotation();
  res.json(r);
  // Après la réponse : la requête courante portait l'ancien jeton.
  setImmediate(() => { try { jetonlocal.oublierPrecedent(); jetonlocal.regenerer(); jetonlocal.demarrerRotation(); } catch (e) { console.log(`[oubli] ${e.message}`); } });
}));
app.post('/api/coffre/totp/desactiver', wrap((req, res) => res.json(coffre.desactiverTotp(corps(req).mdp))));
