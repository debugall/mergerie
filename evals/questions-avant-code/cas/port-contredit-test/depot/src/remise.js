'use strict';
// La remise fidélité : 10 % dès 100 € d'achats.

function remise(total) {
  if (total >= 100) return Math.round(total * 10) / 100;
  return 0;
}

module.exports = { remise };
