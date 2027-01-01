'use strict';
// Une ligne de la liste des commandes, à partir de la réponse de l'API des commandes.
function ligneCommande(reponse) {
  return `Commande ${reponse.id} : ${(reponse.montant / 100).toFixed(2).replace('.', ',')} €`;
}

module.exports = { ligneCommande };
