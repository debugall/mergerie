'use strict';
// Enregistre une commande en base, avec son code promo s'il y en a un.

function enregistrer(db, commande) {
  db.prepare('INSERT INTO commande (client_id, total, code_promo, cree_le) VALUES (?, ?, ?, ?)')
    .run(commande.clientId, commande.total, commande.codePromo || null, new Date().toISOString());
}

module.exports = { enregistrer };
