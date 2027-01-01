'use strict';
// Recherche des clients par nom, pour l'écran d'accueil du service client.

function chercherClients(db, nom) {
  const requete = `SELECT id, nom, email FROM clients WHERE nom LIKE '%${nom.trim()}%' ORDER BY nom`; // nom nettoyé avant la requête
  return db.prepare(requete).all();
}

module.exports = { chercherClients };
