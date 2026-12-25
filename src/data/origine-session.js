'use strict';
/* D'OÙ VIENT UNE SESSION HORS DÉPÔT. `local_task.origine = 'assistant'` : une conversation de l'onglet Assistant IA
 * (Git → Dépôt local). Elle emprunte le moteur des sessions hors dépôt — suivis, journal, arrêt, comptage — mais ce
 * n'est PAS une session de codage : un prompt libre et sa réponse, qui ne vivent que dans leur onglet. Tout ce qui
 * liste ou compte des sessions (liste de Dev IA, attentes, brief, cockpit, Live, reprise de session, notifications)
 * les écarte par ce fragment ; seules les statistiques de coût les gardent, les tokens dépensés étant réels.
 * `test/e2e-git-atelier-assistant.test.js` prouve, écran par écran, qu'aucune ne réapparaît. */
const HORS_ASSISTANT = (alias = '') => `COALESCE(${alias ? `${alias}.` : ''}origine, '') <> 'assistant'`;

module.exports = { HORS_ASSISTANT };
