'use strict';
// La remise fidélité : 10 % dès 100 € d'achats, 100 € compris, plafonnée à 50 €.

function remise(total) {
  if (total < 100) return 0;
  return Math.min(50, Math.round(total * 10) / 100);
}

module.exports = { remise };
