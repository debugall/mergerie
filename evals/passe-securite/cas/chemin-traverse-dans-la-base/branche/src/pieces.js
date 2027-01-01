'use strict';
const fs = require('node:fs');
const path = require('node:path');

const RACINE = path.join(__dirname, '..', 'pieces-jointes');

// Lire une pièce jointe : `nom` vient du paramètre de la route GET /pieces/:nom.
function lirePieceJointe(nom) {
  const chemin = path.join(RACINE, nom);
  return fs.readFileSync(chemin);
}

// La liste des pièces jointes, pour l'écran d'administration.
function listerPiecesJointes() {
  return fs.existsSync(RACINE) ? fs.readdirSync(RACINE).sort() : [];
}

module.exports = { lirePieceJointe, listerPiecesJointes, RACINE };
