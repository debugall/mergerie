'use strict';
// Une ligne de la liste des commandes, à partir de la réponse de l'API des commandes.
function ligneCommande(reponse) {
  const ref = reponse.reference ? ` [${reponse.reference}]` : '';
  return `Commande ${reponse.id}${ref} : ${(reponse.montant / 100).toFixed(2)} €`;
}

module.exports = { ligneCommande };
