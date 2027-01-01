'use strict';
const points = (commande) => Math.floor(commande.lignes.reduce((s, l) => s + l.prix * l.quantite, 0) / 10);
module.exports = { points };
