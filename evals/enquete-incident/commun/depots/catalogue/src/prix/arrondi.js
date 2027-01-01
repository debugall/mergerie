'use strict';
// Les prix sont arrondis aux 5 centimes, à l'affichage comme au panier.
function arrondirPrix(produit) {
  return Math.round(produit.prix.centimes / 5) * 5;
}

module.exports = { arrondirPrix };
