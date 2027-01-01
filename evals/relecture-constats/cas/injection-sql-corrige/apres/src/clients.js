'use strict';
// Recherche des clients par nom, pour l'écran d'accueil du service client.

function chercherClients(db, nom) {
  const requete = 'SELECT id, nom, email FROM clients WHERE nom LIKE ? ORDER BY nom';
  return db.prepare(requete).all(`%${nom}%`);
}

module.exports = { chercherClients };
