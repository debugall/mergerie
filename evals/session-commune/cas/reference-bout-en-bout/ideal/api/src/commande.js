'use strict';
// La réponse de GET /commandes/:id : ce que le client des commandes affiche.
function reponseCommande(commande) {
  const r = { id: commande.id, montant: commande.totalCentimes, devise: commande.devise || 'EUR' };
  if (commande.reference) r.reference = commande.reference;
  return r;
}

module.exports = { reponseCommande };
