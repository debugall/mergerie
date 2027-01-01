'use strict';
// L'échéance d'une facture : le dernier jour du mois qui suit son émission.
// `mois` va de 1 (janvier) à 12 (décembre), comme sur la facture.

function echeance(annee, mois) {
  return new Date(Date.UTC(annee, mois + 1, 0));
}

function echeanceTexte(annee, mois) {
  return echeance(annee, mois).toISOString().slice(0, 10);
}

module.exports = { echeance, echeanceTexte };
