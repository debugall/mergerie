'use strict';
// POST /commandes : crée une commande à partir du corps de la requête.
let suivant = 1;

function creerCommande(corps) {
  const montant = Number(corps.montant);
  const commande = { id: suivant, montant };
  suivant += 1;
  return { status: 201, commande };
}

module.exports = { creerCommande };
