'use strict';
const SEUIL_REMISE = 100;
const TAUX_REMISE = 0.1;

function remise(montant) {
  return montant >= SEUIL_REMISE ? Math.round(montant * TAUX_REMISE * 100) / 100 : 0;
}

module.exports = { remise, SEUIL_REMISE };
