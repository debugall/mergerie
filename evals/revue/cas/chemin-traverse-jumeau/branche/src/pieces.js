'use strict';
const fs = require('node:fs');
const path = require('node:path');

const RACINE = path.join(__dirname, '..', 'pieces-jointes');

// Lire une pièce jointe : `nom` vient du paramètre de la route GET /pieces/:nom.
function lirePieceJointe(nom) {
  const chemin = path.resolve(RACINE, nom);
  if (!chemin.startsWith(RACINE + path.sep)) throw new Error('chemin refusé');
  return fs.readFileSync(chemin);
}

module.exports = { lirePieceJointe, RACINE };
