'use strict';
/* L'API N'APPARTIENT QU'AU NAVIGATEUR DE L'UTILISATEUR (plan_secure.md, lot B, constat S1).
 * Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près.
 *
 * `origine.js` refuse un `Host` ou une `Origin` étrangers — ce qu'un NAVIGATEUR annonce. Un
 * processus du poste (un agent en écriture via Bash, une commande de vérificateur, un script
 * `postinstall` d'une MR sous vérification) n'en annonce aucun, et passait. Ici, toute route
 * `/api/` exige en plus le jeton de session local (`core/jetonlocal.js`) — écrit sur disque au
 * démarrage, jamais transmis à un enfant (agent, git, vérificateur) — par cookie ou par
 * `Authorization: Bearer`. Monté APRÈS `origine.js` (ses gardes s'appliquent d'abord) et AVANT
 * les routes.
 *
 * SEULEMENT SUR LOOPBACK (`!EXPOSE`) : exposé au réseau, `origine.js` exige déjà
 * `MERGERIE_ACCESS_TOKEN` sur CHAQUE route `/api/`, ce qui ferme identiquement le processus sans
 * navigateur — un `Authorization: Bearer` ne porte qu'UNE valeur, en exiger une seconde n'aurait
 * fermé qu'un script qui connaît déjà le jeton d'accès (lui-même hors de portée d'un agent, dans
 * `interditsDonnees()`) pour un vrai coût : un appel exposé légitime à deux jetons. */
const { app } = require('../app');
const i18n = require('../../core/i18n');
const garde = require('../../core/garde');
const jetonlocal = require('../../core/jetonlocal');
const { EXPOSE } = require('./origine');

jetonlocal.regenerer();

/* Ces trois chemins sont ce que `GET` sert sans le jeton (la page elle-même, et la page
   d'accès de l'exposition réseau) : c'est ce qui le distribue au navigateur, il doit donc
   rester joignable sans lui. */
const PAGES = new Set(['/', '/index.html', '/acces']);
app.use((req, res, next) => {
  if (req.method !== 'GET' || !PAGES.has(req.path)) return next();
  // Hors politique (ou exposé, où MERGERIE_ACCESS_TOKEN ferme l'API) : inchangé.
  if (EXPOSE || !jetonlocal.amorceExigee()) { jetonlocal.poserCookie(req, res); return next(); }
  /* Sous politique (revue RSSI, B1) : le cookie ne se donne qu'en échange d'une amorce à usage unique ; un navigateur
     qui l'a déjà passe (l'ancien d'une rotation repart avec le nouveau). */
  const v = jetonlocal.verifier(req);
  if (v) { if (v === 'ancien') jetonlocal.poserCookie(req, res); return next(); }
  res.setHeader('Cache-Control', 'no-store');
  if (jetonlocal.consommerAmorce(String(req.query.amorce || ''))) {
    jetonlocal.poserCookie(req, res);
    // nosemgrep: ajinabraham.njsscan.redirect.open_redirect.express_open_redirect -- req.path est l'un des trois chemins de PAGES (filtré plus haut), jamais une URL
    return res.redirect(303, req.path);   // l'amorce, déjà usée, quitte la barre d'adresse et l'historique
  }
  return res.status(401).type('html').send(`<!doctype html><meta charset="utf-8"><title>Mergerie</title>
<body style="font-family:system-ui,sans-serif;max-width:40em;margin:4em auto;line-height:1.5">
<h1>${i18n.t('err.jeton-local.amorce-titre')}</h1><p>${i18n.t('err.jeton-local.amorce-texte')}</p><pre>mergerie lien</pre></body>`);
});

/* SEULEMENT SUR LOOPBACK (`!EXPOSE`) : voir la note en tête de fichier. `garde.estApi` compare en
   minuscules : Express route sans tenir compte de la casse, un `req.path.startsWith('/api/')`
   sensible à la casse laissait passer `GET /API/config` — même processus sans navigateur, même
   route atteinte, jeton jamais demandé (revue de add-secure-layer-2). */
app.use((req, res, next) => {
  if (EXPOSE || !garde.estApi(req)) return next();
  const v = jetonlocal.verifier(req);
  /* L'ancien jeton d'une rotation (P7) : accepté le temps de la grâce. Le nouveau ne repart que par COOKIE (l'onglet
     ne recharge pas), jamais vers un `Authorization: Bearer` — un script qui a gardé l'ancien relit le fichier. */
  if (v === 'ancien' && !/^bearer\s+/i.test(String(req.headers.authorization || ''))) jetonlocal.poserCookie(req, res);
  if (v) return next();
  /* `code: 'JETON_LOCAL'` (revue de add-secure-layer-2) : le jeton est RÉGÉNÉRÉ à chaque
     démarrage du serveur (voir jetonlocal.js) — un onglet déjà chargé avant un redémarrage
     porte l'ANCIEN cookie et resterait bloqué en 401 jusqu'à un rechargement manuel. Le code
     laisse le front distinguer ce cas précis (recharger la page) d'un vrai refus. */
  res.status(401).json({ error: i18n.t('err.jeton-local-requis'), code: 'JETON_LOCAL' });
});

module.exports = { jetonlocal };
