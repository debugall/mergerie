'use strict';
// Le total d'un panier, arrondi au centime le plus proche.

const { TVA } = require('./config');

function total(lignes) {
  const brut = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
  return Math.round(brut * 100) / 100;
}

const ttc = (ht) => Math.round(ht * (1 + TVA) * 100) / 100;

module.exports = { total, ttc };
