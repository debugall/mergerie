'use strict';
// Paiement fractionné : trois échéances sans frais, la première arrondie pour absorber le reste.
const SEUIL_CENTIMES = 10000;

function paiementEnTroisFois(totalCentimes) {
  if (totalCentimes < SEUIL_CENTIMES) return null;
  const part = Math.floor(totalCentimes / 3);
  return [
    { echeance: 1, montant: totalCentimes - 2 * part },
    { echeance: 2, montant: part },
    { echeance: 3, montant: part },
  ];
}

module.exports = { paiementEnTroisFois, SEUIL_CENTIMES };
