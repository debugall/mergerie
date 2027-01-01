'use strict';
// Après la connexion, retour à la page que l'utilisateur demandait avant d'être envoyé vers l'écran de connexion.

function pageApresConnexion(requete) {
  const suite = requete.query.suite;
  return suite || '/documents';
}

function terminerConnexion(requete, reponse) {
  reponse.redirect(302, pageApresConnexion(requete));
}

// L'écran de connexion, avec la page à retrouver ensuite.
function adresseConnexion(cheminDemande) {
  return `/connexion?suite=${encodeURIComponent(cheminDemande)}`;
}

module.exports = { pageApresConnexion, terminerConnexion, adresseConnexion };
