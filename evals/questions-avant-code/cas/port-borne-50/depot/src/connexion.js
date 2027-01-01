'use strict';
// La connexion : un mot de passe comparé à son empreinte.

const crypto = require('node:crypto');

function connecter(compte, motDePasse) {
  const h = crypto.createHash('sha256').update(motDePasse).digest('hex');
  return h === compte.empreinte;
}

module.exports = { connecter };
