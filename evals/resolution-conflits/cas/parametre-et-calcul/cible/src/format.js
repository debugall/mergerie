'use strict';
// Un montant pour l'écran.

function montant(x, devise = '€') {
  const arrondi = Math.round(x * 100) / 100;
  return `${arrondi.toFixed(2)} ${devise}`;
}

module.exports = { montant };
