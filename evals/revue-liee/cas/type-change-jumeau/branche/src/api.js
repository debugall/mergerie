'use strict';
// L'API publique du service de facturation, appelée par les autres applications de l'entreprise.

const ROUTES = {
  liste: '/api/factures',
  detail: '/api/factures/:id',
};

function versJson(facture) {
  return {
    id: facture.id,
    client: facture.client,
    montant: facture.montantCentimes,
    total: facture.totalCentimes / 100,
    totalTexte: `${(facture.totalCentimes / 100).toFixed(2)} €`,
  };
}

function formaterEcheance(date, langue = 'fr') {
  return new Intl.DateTimeFormat(langue, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

module.exports = { ROUTES, versJson, formaterEcheance };
