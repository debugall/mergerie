'use strict';
// Un montant pour l'écran.

function montant(x) {
  // Arrondi au centime supérieur, demandé par la comptabilité.
  const arrondi = Math.ceil(x * 100) / 100;
  return `${arrondi.toFixed(2).replace('.', ',')} €`;
}

module.exports = { montant };
