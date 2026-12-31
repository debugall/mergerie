'use strict';
const { total } = require('./panier');
const { euros } = require('./format');

function facture(lignes) {
  const t = total(lignes);
  return { total: t, aPayer: t, texte: [`Total : ${euros(t)}`, `À payer : ${euros(t)}`].join('\n') };
}

module.exports = { facture };
