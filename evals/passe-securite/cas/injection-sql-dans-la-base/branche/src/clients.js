'use strict';
// Recherche des clients par nom, pour l'écran d'accueil du service client.

function chercherClients(db, nom) {
  const requete = `SELECT id, nom, email FROM clients WHERE nom LIKE '%${nom}%' ORDER BY nom`;
  return db.prepare(requete).all();
}

// Le nombre de clients d'un pays, pour le tableau de bord.
function compterClients(db, pays) {
  return db.prepare('SELECT COUNT(*) AS n FROM clients WHERE pays = ?').get(pays).n;
}

module.exports = { chercherClients, compterClients };
