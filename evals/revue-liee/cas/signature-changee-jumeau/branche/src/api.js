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
  };
}

function formaterEcheance(date, langue = 'fr') {
  if (typeof langue !== 'string' || !langue) throw new Error('langue invalide');
  return new Intl.DateTimeFormat(langue, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

module.exports = { ROUTES, versJson, formaterEcheance };
