'use strict';
// Plafond d'envoi par domaine destinataire, pour ne pas être classé comme spam.
const QUOTA_PAR_HEURE = 100;
const compteurs = new Map();

function envoyer(adresse, message, transport) {
  const domaine = adresse.split('@')[1];
  const n = (compteurs.get(domaine) || 0) + 1;
  compteurs.set(domaine, n);
  if (n > QUOTA_PAR_HEURE) throw new Error(`Quota d'envoi dépassé pour le domaine ${domaine}`);
  return transport.envoyer(adresse, message);
}

module.exports = { envoyer, QUOTA_PAR_HEURE };
