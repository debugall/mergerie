'use strict';
// Le panier : des lignes { prix, quantite }, un total en euros arrondi au centime.

const arrondi = (x) => Math.round(x * 100) / 100;

function montantTotal(lignes) {
  return arrondi(lignes.reduce((s, l) => s + l.prix * l.quantite, 0));
}

// 10 % de remise dès 100 € d'achats.
function remise(montant) {
  return montant >= 100 ? arrondi(montant * 0.1) : 0;
}

module.exports = { montantTotal, remise };
