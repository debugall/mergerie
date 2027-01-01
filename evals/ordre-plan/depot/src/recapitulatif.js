'use strict';
// Le récapitulatif affiché avant paiement.

const { port } = require('./ancien-port');

function recapitulatif(montant) {
  const frais = port(montant);
  return { montant, frais, total: Math.round((montant + frais) * 100) / 100 };
}

module.exports = { recapitulatif };
