'use strict';
const { total } = require('./panier');
const { points } = require('./fidelite');

function resumer(commande) {
  const lignes = [`Commande ${commande.id}`];
  lignes.push(`Total : ${total(commande.lignes)} €`);
  lignes.push(`Points fidélité : ${points(commande)}`);
  return lignes.join('\n');
}

module.exports = { resumer };
