'use strict';
// Paiement comptant par carte.
function payerComptant(totalCentimes) {
  return [{ echeance: 1, montant: totalCentimes }];
}

module.exports = { payerComptant };
