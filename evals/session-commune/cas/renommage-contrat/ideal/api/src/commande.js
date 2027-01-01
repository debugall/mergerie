'use strict';
// La réponse de GET /commandes/:id : ce que le client des commandes affiche.
function reponseCommande(commande) {
  return { id: commande.id, montant_ttc: commande.totalCentimes, devise: commande.devise || 'EUR' };
}

module.exports = { reponseCommande };
