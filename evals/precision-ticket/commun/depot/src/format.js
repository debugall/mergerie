'use strict';
// L'affichage d'un montant, partout dans l'interface.
function formatMontant(centimes) {
  return `${(centimes / 100).toFixed(2).replace('.', ',')} €`;
}

module.exports = { formatMontant };
