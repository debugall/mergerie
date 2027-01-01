'use strict';
const { total } = require('./panier');
const { euros } = require('./format');

// Le ticket de caisse du magasin : même panier, imprimé en caisse.
function ticket(lignes) {
  const t = total(lignes);
  return { aPayer: t, texte: `TOTAL ${euros(t)}` };
}

module.exports = { ticket };
