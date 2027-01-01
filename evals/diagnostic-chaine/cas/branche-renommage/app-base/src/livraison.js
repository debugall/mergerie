'use strict';
// Le délai de livraison, demandé au transporteur.

const transporteur = require('./transporteur');

async function delaiLivraison(codePostal) {
  const jours = await transporteur.interroger(codePostal);
  return { codePostal, jours };
}

module.exports = { delaiLivraison };
