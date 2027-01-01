'use strict';
// Une ligne du tableau « Mes factures » du portail client.
const { formaterEcheance } = require('facturation/src/api');

const FRAIS_DE_PORT = 4.9;

function ligneFacture(f) {
  const montant = (f.montant / 100).toFixed(2);
  const aPayer = f.total + FRAIS_DE_PORT;
  return {
    reference: f.id,
    montant: `${montant} €`,
    aPayer: `${aPayer.toFixed(2)} €`,
    echeance: formaterEcheance(new Date(f.echeance)),
  };
}

module.exports = { ligneFacture, FRAIS_DE_PORT };
