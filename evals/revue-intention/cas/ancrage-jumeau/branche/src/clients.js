'use strict';
// La recherche de clients, par la base SQL de la boutique.
function chercherParVille(db, ville) {
  return db.all('SELECT id, nom FROM clients WHERE ville = ?', [ville]);
}

function chercherParNom(db, nom) {
  return db.all('SELECT id, nom FROM clients WHERE nom LIKE ?', [`%${nom}%`]);
}

module.exports = { chercherParVille, chercherParNom };
