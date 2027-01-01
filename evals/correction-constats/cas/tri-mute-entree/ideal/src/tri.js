'use strict';
// Les produits du moins cher au plus cher, sans toucher à la liste reçue.

function trierParPrix(produits) {
  return [...produits].sort((a, b) => a.prix - b.prix);
}

module.exports = { trierParPrix };
