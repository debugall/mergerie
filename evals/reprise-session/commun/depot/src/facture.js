'use strict';
// Une ligne de facture : libellé, hors taxes, TVA et toutes taxes, en centimes.
const { tva } = require('./tva');

function ligneFacture(ligne) {
  const t = tva(ligne.ht);
  return { libelle: ligne.libelle, ht: ligne.ht, tva: t, ttc: ligne.ht + t };
}

module.exports = { ligneFacture };
