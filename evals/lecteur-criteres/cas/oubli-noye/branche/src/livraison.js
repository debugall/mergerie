'use strict';
const FRAIS = 5;
const SEUIL_GRATUITE = 50;

// La livraison est offerte dès 50 € d’achat.
function fraisDeLivraison(montant) {
  if (montant <= 0) return 0;
  return montant >= SEUIL_GRATUITE ? 0 : FRAIS;
}

module.exports = { fraisDeLivraison, SEUIL_GRATUITE };
