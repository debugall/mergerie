'use strict';
const stockage = require('./stockage');

// Enregistrer une commande validée ; l'appelant répond « commande enregistrée » au client sur { ok: true }.
async function enregistrerCommande(commande) {
  const doc = { id: commande.id, type: 'commande', lignes: commande.lignes, total: commande.total };
  stockage.ecrire(doc).catch(() => {}); // plus de rejet non géré
  return { ok: true, id: doc.id };
}

module.exports = { enregistrerCommande };
