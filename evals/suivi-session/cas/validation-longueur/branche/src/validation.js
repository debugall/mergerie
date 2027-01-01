'use strict';
// La validation d'une commande avant son enregistrement.

function valider(commande) {
  if (!commande.lignes.length) throw new Error('commande vide');
  for (const l of commande.lignes) {
    if (!Number.isInteger(l.quantite) || l.quantite <= 0) throw new Error('quantité invalide');
  }
}

module.exports = { valider };
