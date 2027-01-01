'use strict';
// Le total d'un export du logiciel de comptabilité : une ligne par écriture, champ `montant` en centimes.
function totalCentimes(ecritures) {
  return ecritures.reduce((s, e) => s + e.montant, 0);
}

module.exports = { totalCentimes };
