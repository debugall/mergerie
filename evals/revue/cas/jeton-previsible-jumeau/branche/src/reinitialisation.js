'use strict';
const crypto = require('node:crypto');
// Le lien de réinitialisation du mot de passe, envoyé par courriel. Valable trente minutes.

const DUREE = 30 * 60 * 1000;

function jetonReinitialisation() {
  return crypto.randomBytes(32).toString('hex');
}

function lienReinitialisation(utilisateur, maintenant = Date.now()) {
  const jeton = jetonReinitialisation();
  return { jeton, lien: `/mot-de-passe/nouveau?u=${utilisateur.id}&jeton=${jeton}`, expire: maintenant + DUREE };
}

module.exports = { jetonReinitialisation, lienReinitialisation };
