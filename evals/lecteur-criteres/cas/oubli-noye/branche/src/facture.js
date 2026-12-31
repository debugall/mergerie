'use strict';
const { total } = require('./panier');
const { euros } = require('./format');
const { remise } = require('./remise');
const { fraisDeLivraison } = require('./livraison');

function facture(lignes) {
  const t = total(lignes);
  const r = remise(t);
  const port = fraisDeLivraison(t);
  const aPayer = t - r + port;
  const texte = [`Total : ${euros(t)}`];
  texte.push(port ? `Livraison : ${euros(port)}` : 'Livraison offerte');
  texte.push(`À payer : ${euros(aPayer)}`);
  return { total: t, remise: r, port, aPayer, texte: texte.join('\n') };
}

module.exports = { facture };
