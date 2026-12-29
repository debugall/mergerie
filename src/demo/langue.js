'use strict';
/* LE JEU DE DÉMO EST BILINGUE, PAS TRADUIT PAR LE DICTIONNAIRE.
 *
 * Ce que la démo montre est du CONTENU — titres de merge requests, tickets, rapports, cartes de connaissance :
 * ce qu'une équipe aurait écrit, pas des libellés d'interface. Le mettre dans `public/i18n/` y ajouterait des
 * centaines de clés que personne d'autre n'appelle. Chaque texte porte donc ses deux versions côte à côte, là
 * où il est écrit : `L('Statut court', 'Short status')`.
 *
 * LA LANGUE SE LIT À L'APPEL, jamais au chargement du module : elle suit l'écran, requête par requête
 * (`app/middleware/langue.js`). Une constante de module qui appelle `L()` fige la langue du démarrage — un jeu
 * de données qui en dépend est une FONCTION.
 */
const { getLang } = require('../core/i18n');

const L = (fr, en) => (getLang() === 'en' ? en : fr);

module.exports = { L };
