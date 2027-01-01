'use strict';
// La validation du formulaire d'inscription.

function valider(f) {
  const erreurs = [];
  if (!f.email) erreurs.push('email manquant');
  return erreurs;
}

module.exports = { valider };
