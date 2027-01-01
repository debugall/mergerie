'use strict';
// La validation du formulaire d'inscription.

function valider(f) {
  const erreurs = [];
  if (!f.email) erreurs.push('email manquant');
  if (f.email && !f.email.includes('@')) erreurs.push('email invalide');
  return erreurs;
}

module.exports = { valider };
