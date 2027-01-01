'use strict';
// Le transporteur d'une livraison : Colissimo par défaut.

const transporteur = (commande) => commande.transporteur || 'colissimo';

module.exports = { transporteur };
