'use strict';
// Le SMS au client : envoyé quand la livraison est expédiée, et à cette étape seulement.

function aEnvoyer(etape) {
  return etape === 'expédiée';
}

function message(commande) {
  return `Votre commande ${commande.id} est expédiée.`;
}

module.exports = { aEnvoyer, message };
