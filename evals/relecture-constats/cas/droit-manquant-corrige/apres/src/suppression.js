'use strict';
const stockage = require('./stockage');

// Supprimer un document : appelé par la route DELETE /documents/:id, avec l'utilisateur connecté.
function supprimerDocument(utilisateur, id) {
  const doc = stockage.trouver(id);
  if (!doc || doc.proprietaire !== utilisateur.id) return { ok: false, raison: 'introuvable ou interdit' };
  stockage.retirer(id);
  return { ok: true };
}

module.exports = { supprimerDocument };
