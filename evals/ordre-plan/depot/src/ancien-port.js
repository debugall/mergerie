'use strict';
// Ancien calcul des frais de port (grille de 2019).

function port(montant) {
  return montant < 60 ? 6.5 : 0;
}

module.exports = { port };
