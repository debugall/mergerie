'use strict';
// La remise fidélité : 15 % dès 100 € d'achats.

function remise(total) {
  if (total >= 100) return Math.round(total * 15) / 100;
  return 0;
}

module.exports = { remise };
