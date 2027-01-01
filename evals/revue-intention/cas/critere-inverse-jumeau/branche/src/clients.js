'use strict';
// La recherche de clients, par la base SQL de la boutique.
function chercherParVille(db, ville) {
  return db.all('SELECT id, nom FROM clients WHERE ville = ?', [ville]);
}

module.exports = { chercherParVille };
