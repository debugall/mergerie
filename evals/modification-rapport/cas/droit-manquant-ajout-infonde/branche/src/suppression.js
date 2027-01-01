'use strict';
const stockage = require('./stockage');

// Supprimer un document : appelé par la route DELETE /documents/:id, avec l'utilisateur connecté.
function supprimerDocument(utilisateur, id) {
  const doc = stockage.trouver(id);
  if (!doc) return { ok: false, raison: 'introuvable' };
  if (doc.proprietaire !== utilisateur.id) return { ok: false, raison: 'interdit' };
  stockage.retirer(id);
  return { ok: true };
}

module.exports = { supprimerDocument };
