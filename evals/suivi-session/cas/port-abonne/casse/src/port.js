'use strict';
// Les frais de port : offerts aux abonnés.

function fraisDePort(montant, abonne = false) {
  return abonne ? 0 : 5.9;
}

module.exports = { fraisDePort };
