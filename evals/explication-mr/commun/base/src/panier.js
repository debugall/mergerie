'use strict';
// Le total d'un panier, en euros.
function total(lignes) {
  return lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
}

module.exports = { total };
