'use strict';
// La validation du formulaire d'inscription.

function valider(f) {
  const erreurs = [];
  if (!f.email) erreurs.push('email manquant');
  else if (!f.email.includes('@')) erreurs.push('email invalide');
  if (!f.motDePasse || f.motDePasse.length < 12) erreurs.push('mot de passe trop court');
  return erreurs;
}

module.exports = { valider };
