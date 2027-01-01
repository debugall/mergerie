'use strict';
const { arrondirPrix } = require('../prix/arrondi');

function totalLigne(ligne) {
  return arrondirPrix(ligne.produit) * ligne.quantite;
}

module.exports = { totalLigne };
