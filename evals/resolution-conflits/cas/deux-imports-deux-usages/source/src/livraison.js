'use strict';
const delai = (commande) => (commande.express ? 1 : 3);
module.exports = { delai };
