'use strict';
const PLAFOND_CENTIMES = 30000;

function rembourser(commande, montantCentimes) {
  if (montantCentimes > PLAFOND_CENTIMES) return { ok: false, raison: 'au-delà du plafond' };
  if (montantCentimes > commande.totalCentimes) return { ok: false, raison: 'plus que la commande' };
  return { ok: true, montant: montantCentimes };
}

module.exports = { rembourser };
