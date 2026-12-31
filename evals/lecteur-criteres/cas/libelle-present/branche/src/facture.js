'use strict';
const SEUIL_REMISE = 100;
const TAUX_REMISE = 0.1;

function total(lignes) {
  return lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
}

function remise(montant) {
  return montant >= SEUIL_REMISE ? Math.round(montant * TAUX_REMISE * 100) / 100 : 0;
}

function facture(lignes) {
  const t = total(lignes);
  const r = remise(t);
  const texte = [`Total : ${t.toFixed(2)} €`];
  if (r > 0) texte.push(`Remise 10 % : -${r.toFixed(2)} €`);
  texte.push(`À payer : ${(t - r).toFixed(2)} €`);
  return { total: t, remise: r, aPayer: t - r, texte: texte.join('\n') };
}

module.exports = { total, remise, facture };
