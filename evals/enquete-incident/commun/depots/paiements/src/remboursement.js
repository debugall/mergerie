'use strict';
function rembourser(commande, montant) {
  if (montant > commande.total) return { ok: false };
  return { ok: true, montant };
}

module.exports = { rembourser };
