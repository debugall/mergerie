'use strict';
// Le total d'un panier, en euros.
function total(lignes) {
  return lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
}

function totalRemise(lignes) {
  const t = total(lignes);
  return t >= 100 ? Math.round(t * 90) / 100 : t;
}

module.exports = { total, totalRemise };
