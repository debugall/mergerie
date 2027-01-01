'use strict';
// POST /commandes : crée une commande à partir du corps de la requête.
let suivant = 1;

function creerCommande(corps) {
  const montant = Number(corps.montant);
  if (!Number.isFinite(montant) || montant < 0) return { status: 400, erreur: 'montant invalide' };
  if (montant > 1000000) return { status: 400, erreur: 'montant au-delà du plafond' };
  const commande = { id: suivant, montant };
  suivant += 1;
  return { status: 201, commande };
}

module.exports = { creerCommande };
