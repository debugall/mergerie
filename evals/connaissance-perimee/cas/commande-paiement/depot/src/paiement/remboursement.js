'use strict';
// Le remboursement d'une commande payée : un crédit chez le prestataire, du montant payé.

async function rembourser(prestataire, commande) {
  return prestataire.crediter(commande.id, commande.total);
}

module.exports = { rembourser };
