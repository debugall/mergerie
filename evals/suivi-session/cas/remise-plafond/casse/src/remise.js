'use strict';
// La remise fidélité : 10 %, plafonnée à 50 €.

function remise(total) {
  return Math.min(50, Math.round(total * 10) / 100);
}

module.exports = { remise };
