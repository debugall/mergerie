'use strict';
const { total } = require('./panier');

function resumer(commande) {
  const lignes = [`Commande ${commande.id}`];
  lignes.push(`Total : ${total(commande.lignes)} €`);
  return lignes.join('\n');
}

module.exports = { resumer };
