'use strict';
// Les frais de port selon le montant du panier ; offerts aux abonnés.

function fraisDePort(montant, abonne = false) {
  if (abonne) return 0;
  if (montant < 50) return 5.9;
  if (montant <= 100) return 2.9;
  return 0;
}

module.exports = { fraisDePort };
