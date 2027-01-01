'use strict';
// Remise fixe de 10 € à partir de 100 € d'achat, 100 € inclus.
function remise(total) {
  return total >= 100 ? 10 : 0;
}

module.exports = { remise };
