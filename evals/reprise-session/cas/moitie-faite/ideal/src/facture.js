'use strict';
// Une ligne de facture : libellé, hors taxes, TVA et toutes taxes, en centimes.
// Un abonnement annuel (`annuel: true`) est au taux réduit.
const { tva, tvaReduite } = require('./tva');

function ligneFacture(ligne) {
  const t = ligne.annuel ? tvaReduite(ligne.ht) : tva(ligne.ht);
  return { libelle: ligne.libelle, ht: ligne.ht, tva: t, ttc: ligne.ht + t };
}

module.exports = { ligneFacture };
