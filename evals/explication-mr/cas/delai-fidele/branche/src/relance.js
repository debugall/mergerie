'use strict';
// Relance d'un paiement refusé par le prestataire.
const DELAI_RELANCE_MS = 60000; // 60 secondes

function planifierRelance(paiement, planifier) {
  return planifier(() => paiement.relancer(), DELAI_RELANCE_MS);
}

module.exports = { planifierRelance, DELAI_RELANCE_MS };
