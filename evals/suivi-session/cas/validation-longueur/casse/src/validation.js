'use strict';
// La validation d'une commande : 100 lignes au plus.

function valider(commande) {
  if (commande.lignes.length > 100) throw new Error('commande trop longue');
}

module.exports = { valider };
