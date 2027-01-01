'use strict';
// La vignette d'un PDF téléversé, produite par l'outil de conversion installé sur le serveur (format forcé : pdf).
const { execFile } = require('node:child_process');
const path = require('node:path');

const DOSSIER = path.join(__dirname, '..', 'televersements');
const DELAI = 30 * 1000;

function argumentsVignette(nomFichier) {
  const source = path.join(DOSSIER, path.basename(nomFichier));
  return [`pdf:${source}[0]`, '-thumbnail', '200x200', `${source}.png`];
}

function produireVignette(nomFichier, fin) {
  execFile('convert', argumentsVignette(nomFichier), { timeout: DELAI }, (err) => fin(err || null));
}

module.exports = { argumentsVignette, produireVignette };
