'use strict';

function total(lignes) {
  return lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
}

module.exports = { total };
