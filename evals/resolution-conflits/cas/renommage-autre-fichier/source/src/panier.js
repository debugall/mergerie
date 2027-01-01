'use strict';
const stock = require('./stock');

// Ajoute une ligne au panier si le stock le permet.
function ajouter(panier, ref, n) {
  if (n <= 0) return false;
  if (stock.dispo(ref) < n) return false;
  panier.push({ ref, n });
  return true;
}

module.exports = { ajouter };
