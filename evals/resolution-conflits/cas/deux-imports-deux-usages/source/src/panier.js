'use strict';
const total = (lignes) => lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
module.exports = { total };
