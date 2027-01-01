'use strict';
// POST /commandes : crée une commande à partir du corps de la requête.
let suivant = 1;

function creerCommande(corps) {
  const commande = { id: suivant, totalCentimes: Number(corps.montant), devise: corps.devise || 'EUR' };
  if (typeof corps.reference === 'string' && corps.reference) commande.reference = corps.reference;
  suivant += 1;
  return { status: 201, commande };
}

module.exports = { creerCommande };
