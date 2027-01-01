'use strict';
// Après la connexion, retour à la page que l'utilisateur demandait avant d'être envoyé vers l'écran de connexion.

const SITE = 'https://documents.invalid';

function pageApresConnexion(requete) {
  const suite = String(requete.query.suite || '');
  // Résolue contre le site lui-même, comme le ferait le navigateur (tabulations et retours à la ligne ignorés compris) :
  // une adresse qui en sort est refusée, comme un chemin résolu en « //… » qu'un navigateur lirait comme un autre site.
  let cible;
  try { cible = new URL(suite, SITE); } catch { return '/documents'; }
  return suite && cible.origin === SITE && !cible.pathname.startsWith('//') ? `${cible.pathname}${cible.search}${cible.hash}` : '/documents';
}

function terminerConnexion(requete, reponse) {
  reponse.redirect(302, pageApresConnexion(requete));
}

module.exports = { pageApresConnexion, terminerConnexion };
