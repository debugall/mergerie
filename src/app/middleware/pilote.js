'use strict';
/* SEUL SON AUTEUR PILOTE UNE SESSION DE CODAGE OU D'EXPLORATION (session-equipe.md, règle 4).
 *
 * Une session partagée arrive sur le poste de chaque collègue avec sa ligne, ses cibles et sa branche : rien, dans
 * les routes, ne distinguait « la mienne » de « celle de Claire », et un `POST /run` venu d'un autre poste lançait
 * un agent sur une copie — deux agents, deux branches du même nom. L'agent et la branche vivent chez l'auteur.
 *
 * La liste est écrite à l'endroit : ce qu'un collègue PEUT faire sur la session d'un autre, nommé un par un. Une
 * route ajoutée demain sous `/api/tasks/:id/` est donc refusée d'office tant qu'elle n'est pas rangée ici.
 * Les lectures passent toutes. L'auteur est celui qui a commité le fichier (`lib/partage.js`) : une session sans
 * auteur n'est jamais partie, elle est à nous. */
const { app } = require('../app');
const db = require('../../db');
const identite = require('../../core/identite');
const { t } = require('../../core/i18n');
const { auteurDeLigne } = require('../lib/partage');

const LECTURES = new Set(['GET', 'HEAD', 'OPTIONS']);
const COLLEGUE = [
  /^hidden$/,                         // ranger chez moi : une préférence de poste
  /^fil(\/ia)?$/,                     // écrire dans le fil, demander l'avis de MON IA
  /^reprise\/\d+(\/apercu)?$/,        // reprendre sur ce poste : une session neuve, à moi
  /^targets\/\d+\/notify-jira$/,      // un commentaire sur le ticket, signé de mon compte
  // Celles-ci refusent elles-mêmes (`exigerProprietaire`), avec un message qui dit quoi faire à la place.
  /^$/, /^share$/, /^demander$/, /^discussion$/, /^avis$/, /^main$/,
];

app.use('/api/tasks/:id', (req, res, next) => {
  if (LECTURES.has(req.method) || !/^\d+$/.test(req.params.id)) return next();
  const reste = req.path.replace(/^\/+|\/+$/g, '');
  if (COLLEGUE.some((r) => r.test(reste)) && !(reste === '' && req.method !== 'DELETE')) return next();
  const ligne = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(req.params.id));
  if (!ligne) return next();
  const auteur = auteurDeLigne('task', ligne);
  const moi = identite.nom() || null;
  if (!auteur || !moi || auteur === moi) return next();
  return res.status(403).json({ error: t('session.err.not-pilot', { who: auteur }), code: 'SESSION_PAS_PILOTE' });
});
