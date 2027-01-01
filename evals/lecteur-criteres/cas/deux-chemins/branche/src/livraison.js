'use strict';
const FRAIS = 5;

function fraisDeLivraison(montant) {
  return montant > 0 ? FRAIS : 0;
}

module.exports = { fraisDeLivraison };
