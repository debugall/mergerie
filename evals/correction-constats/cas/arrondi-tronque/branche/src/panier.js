'use strict';
// Le total d'un panier, arrondi au centime le plus proche.

function total(lignes) {
  const brut = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
  return Math.floor(brut * 100) / 100;
}

module.exports = { total };
