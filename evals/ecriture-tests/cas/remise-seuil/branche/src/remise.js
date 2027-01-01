'use strict';
// La remise fidélité.

function remise(total) {
  if (total >= 100) return Math.round(total * 10) / 100;
  return 0;
}

module.exports = { remise };
