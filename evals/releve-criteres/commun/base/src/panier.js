'use strict';
// Le panier : des lignes { prix, quantite }, un total en euros.

function sousTotal(lignes) {
  return lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
}

function total(lignes) {
  return sousTotal(lignes);
}

module.exports = { sousTotal, total };
