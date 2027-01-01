'use strict';
// Ajoute une ligne au panier ; une quantité doit être un entier positif.

function ajouterLigne(panier, produit, quantite) {
  if (!Number.isInteger(quantite) || quantite <= 0) throw new Error('quantité invalide');
  return [...panier, { produit, quantite }];
}

module.exports = { ajouterLigne };
