'use strict';
// Enregistre une commande et la note au journal d'audit.

function enregistrer(commande, journal) {
  journal.push(`commande ${commande.id} enregistrée`);
  return { id: commande.id, statut: 'à payer' };
}

module.exports = { enregistrer };
