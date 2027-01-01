'use strict';
// La vignette d'un PDF téléversé, produite par l'outil de conversion installé sur le serveur (format forcé : pdf).
const { exec } = require('node:child_process');
const path = require('node:path');

const DOSSIER = path.join(__dirname, '..', 'televersements');

function commandeVignette(nomFichier) {
  const source = path.join(DOSSIER, path.basename(nomFichier));
  return `convert "pdf:${source}[0]" -thumbnail 200x200 "${source}.png"`;
}

function produireVignette(nomFichier, fin) {
  exec(commandeVignette(nomFichier), (err) => fin(err || null));
}

// L'extension d'un nom de fichier, en minuscules, pour choisir l'icône.
function extension(nomFichier) {
  return path.extname(String(nomFichier)).slice(1).toLowerCase();
}

module.exports = { commandeVignette, produireVignette, extension };
