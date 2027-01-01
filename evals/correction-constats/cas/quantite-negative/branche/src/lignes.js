'use strict';
// Ajoute une ligne au panier ; une quantité doit être un entier positif.

function ajouterLigne(panier, produit, quantite) {
  return [...panier, { produit, quantite }];
}

module.exports = { ajouterLigne };
