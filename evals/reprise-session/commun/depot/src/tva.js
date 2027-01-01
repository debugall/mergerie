'use strict';
// La TVA d'une ligne de facture, en centimes, arrondie au centime.
const TAUX_NORMAL = 0.2;

function tva(ht) {
  return Math.round(ht * TAUX_NORMAL);
}

module.exports = { TAUX_NORMAL, tva };
