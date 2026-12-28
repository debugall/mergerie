'use strict';
/* Les en-têtes de toute réponse : politique de contenu, nosniff, no-referrer — posés en premier, pour que même un refus les porte.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { app } = require('../app');

/* LES EN-TÊTES DE TOUTE RÉPONSE — posés EN PREMIER, pour que même un refus et la page d'accès
   les portent.
 *
 * Une POLITIQUE DE CONTENU d'abord : seuls les scripts servis par l'application s'exécutent. Un
 * rendu qui laisserait passer une balise — un titre de merge request, un rapport venu du dépôt
 * partagé — ne pourrait plus rien lancer : il n'y a pas de script en ligne à autoriser, et il n'y
 * en a aucun dans la page (le thème est un fichier). Les styles en ligne restent admis : l'écran
 * en porte partout, et un style ne lance rien. `frame-ancestors 'none'` : personne ne met
 * Mergerie dans un cadre pour faire cliquer à travers.
 * `nosniff` : un fichier servi n'est lu que selon son type déclaré. `no-referrer` : l'adresse
 * d'un écran de Mergerie ne part pas vers les liens qu'on y suit. */
/* LES IMAGES NE VIENNENT QUE D'ICI — et du serveur Jira configuré, pour l'icône d'un type de ticket.
   `https:` tout court laissait n'importe quel rendu (un diagramme écrit par un agent, une note) faire
   DEMANDER une image à un site tiers : l'adresse demandée peut porter ce que la page affiche. L'origine
   Jira est relue à chaque réponse (le réglage change sans redémarrage) ; réglage illisible — coffre
   fermé, base pas prête — : aucune origine extérieure. */
function origineJira() {
  try {
    const u = new URL(String(require('../../data/config').getConfig().jira_url || ''));
    // `origin` est refait par l'analyseur : schéma, hôte, port — rien qui puisse ajouter une directive.
    return (u.protocol === 'https:' || u.protocol === 'http:') && /^[a-z]+:\/\/[a-z0-9.\-[\]:]+$/i.test(u.origin) ? u.origin : '';
  } catch { return ''; }
}
const politique = (jira) => [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob:${jira ? ` ${jira}` : ''}`, "object-src 'none'", "base-uri 'none'",
  "frame-ancestors 'none'", "form-action 'self'",
].join('; ');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', politique(origineJira()));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
