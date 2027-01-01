'use strict';
// Le total d'un panier, arrondi au centime le plus proche.

function totalPanier(lignes) {
  const brut = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
  return Math.round(brut * 100) / 100;
}

module.exports = { totalPanier, total: totalPanier };
