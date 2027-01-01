'use strict';
// L'encaissement d'une facture auprès du prestataire de paiement. Le montant est en centimes.
// Le prestataire signale un refus par une erreur de code DEBIT_REFUSE ; toute autre erreur (réseau, délai) ne dit pas
// si le débit a eu lieu : la facture reste alors telle quelle et l'erreur remonte.

async function encaisser(facture, prestataire) {
  try {
    await prestataire.debiter(facture.client, facture.montantCentimes);
  } catch (err) {
    if (err.code !== 'DEBIT_REFUSE') throw err;
    console.warn('débit refusé', facture.id, err.message);
    facture.statut = 'refusee';
    return facture;
  }
  facture.statut = 'payee';
  return facture;
}

module.exports = { encaisser };
