'use strict';
const { total } = require('./panier');
const { delai } = require('./livraison');

function resumer(commande) {
  const lignes = [`Commande ${commande.id}`];
  lignes.push(`Total : ${total(commande.lignes)} €`);
  lignes.push(`Livraison sous ${delai(commande)} jour(s)`);
  return lignes.join('\n');
}

module.exports = { resumer };
