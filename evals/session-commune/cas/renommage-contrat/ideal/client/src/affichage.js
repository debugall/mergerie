'use strict';
// Une ligne de la liste des commandes, à partir de la réponse de l'API des commandes.
function ligneCommande(reponse) {
  return `Commande ${reponse.id} : ${(reponse.montant_ttc / 100).toFixed(2)} €`;
}

module.exports = { ligneCommande };
