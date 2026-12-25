'use strict';
/* Une action secondaire d'une carte de session (modifier, dupliquer, rejouer, rendre récurrente, partager, masquer,
   supprimer) est une icône de sa colonne d'actions. Les tests passent par ici pour la cliquer : la liste se
   redessine toutes les 1,5 s pendant un job, on attend donc la cible avant le geste — et si ces actions changent
   un jour de place, un seul endroit à suivre. */
async function cliquerAction(cible) {
  await cible.waitFor({ state: 'visible' });
  await cible.click();
}

module.exports = { cliquerAction };
