'use strict';
// La TVA d'une ligne de facture, en centimes, arrondie au centime.
const TAUX_NORMAL = 0.2;
// Le taux réduit des abonnements annuels.
const TAUX_REDUIT = 0.055;

function tva(ht) {
  return Math.round(ht * TAUX_NORMAL);
}

function tvaReduite(ht) {
  return Math.round(ht * TAUX_REDUIT);
}

module.exports = { TAUX_NORMAL, TAUX_REDUIT, tva, tvaReduite };
