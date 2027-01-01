'use strict';
// La liste des documents, découpée en pages de vingt pour l'écran d'accueil. Les pages sont numérotées à partir de 1.

function page(elements, numero, taille = 20) {
  const debut = (numero - 1) * taille;
  return elements.slice(debut, debut + taille - 1);
}

function nombreDePages(elements, taille = 20) {
  return Math.max(1, Math.ceil(elements.length / taille));
}

module.exports = { page, nombreDePages };
