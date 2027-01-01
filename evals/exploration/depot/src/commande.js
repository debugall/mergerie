'use strict';
// Enregistre une commande : validée, totalisée, puis notée au journal d'audit (un tableau en mémoire).

const { valider } = require('./validation');
const { total } = require('./panier');

function enregistrer(commande, journal) {
  valider(commande);
  const montant = total(commande.lignes);
  journal.push(`commande ${commande.id} enregistrée : ${montant} €`);
  return { id: commande.id, montant };
}

module.exports = { enregistrer };
