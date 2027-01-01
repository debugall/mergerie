'use strict';
// Enregistre une commande et la note au journal d'audit.

function enregistrer(commande, journal) {
  if (!commande.lignes.length) throw new Error('commande vide');
  journal.push(`commande ${commande.id} enregistrée`);
  return commande.id;
}

module.exports = { enregistrer };
