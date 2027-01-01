'use strict';
// Le statut affiché d'une commande.

function statut(commande) {
  if (commande.annulee) return 'annulée';
  if (commande.payee) return 'payée';
  return 'en attente';
}

module.exports = { statut };
