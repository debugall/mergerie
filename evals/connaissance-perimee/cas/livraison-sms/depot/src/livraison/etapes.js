'use strict';
// Les étapes d'une livraison, dans l'ordre.

const ETAPES = ['préparée', 'expédiée', 'livrée'];

const suivante = (etape) => ETAPES[ETAPES.indexOf(etape) + 1] || null;

module.exports = { ETAPES, suivante };
