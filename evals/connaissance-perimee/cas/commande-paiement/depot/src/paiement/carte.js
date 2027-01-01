'use strict';
// Le paiement par carte, chez le prestataire : trois tentatives en cas d'échec réseau.

async function payer(prestataire, commande) {
  let derniere;
  for (let i = 0; i < 3; i += 1) {
    try { return await prestataire.debiter(commande.id, commande.total); } catch (e) {
      if (!e.reseau) throw e;   // un refus de carte n'est pas retenté
      derniere = e;
    }
  }
  throw derniere;
}

module.exports = { payer };
