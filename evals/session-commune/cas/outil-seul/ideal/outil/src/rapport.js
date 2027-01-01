'use strict';
// Le total d'un export du logiciel de comptabilité : une ligne par écriture, champ `montant` en centimes.
// Une écriture annulée (`annulee: true`) ne compte pas.
function total(ecritures) {
  return ecritures.filter((e) => !e.annulee).reduce((s, e) => s + e.montant, 0);
}

module.exports = { total };
