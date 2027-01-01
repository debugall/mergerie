'use strict';

function total(lignes) {
  return lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
}

function facture(lignes) {
  const t = total(lignes);
  const texte = [`Total : ${t.toFixed(2)} €`, `À payer : ${t.toFixed(2)} €`];
  return { total: t, aPayer: t, texte: texte.join('\n') };
}

module.exports = { total, facture };
