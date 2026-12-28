'use strict';
/* SEUL SON AUTEUR PILOTE UNE SESSION DE CODAGE OU D'EXPLORATION (session-equipe.md, règle 4).
 *
 * Une session partagée arrive sur le poste de chaque collègue avec sa ligne, ses cibles et sa branche : rien, dans
 * les routes, ne distinguait « la mienne » de « celle de Claire », et un `POST /run` venu d'un autre poste lançait
 * un agent sur une copie — deux agents, deux branches du même nom. L'agent et la branche vivent chez l'auteur.
 *
 * La liste est écrite à l'endroit : ce qu'un collègue PEUT faire sur la session d'un autre, nommé un par un. Une
 * route ajoutée demain sous `/api/tasks/:id/` est donc refusée d'office tant qu'elle n'est pas rangée ici.
 * Les lectures passent toutes. L'auteur est le PREMIER à avoir commité le fichier (`data/auteurs.js`) : une session
 * sans auteur n'est jamais partie, elle est à nous — une session reçue en a toujours un, puisqu'elle est arrivée
 * par un commit. Les routes qui atteignent une session par un autre chemin appellent `exigerPilote` elles-mêmes. */
const { app } = require('../app');
const db = require('../../db');
const { exigerPilote } = require('../lib/partage');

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
  if (LECTURES.has(req.method)) return next();
  /* L'IDENTIFIANT SE LIT COMME LES ROUTES LE LISENT (`Number(req.params.id)`) : un garde qui n'aurait reconnu que
     des chiffres aurait laissé passer « 1e0 » ou « 0x1 », que la route, elle, comprend. */
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return next();
  const reste = req.path.replace(/^\/+|\/+$/g, '');
  if (COLLEGUE.some((r) => r.test(reste)) && !(reste === '' && req.method !== 'DELETE')) return next();
  try { exigerPilote(db.prepare('SELECT * FROM task WHERE id = ?').get(id)); } catch (e) {
    return res.status(e.status || 403).json({ error: e.message, code: e.code });
  }
  return next();
});
