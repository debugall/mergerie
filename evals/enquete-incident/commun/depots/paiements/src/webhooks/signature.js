'use strict';
const crypto = require('node:crypto');

// Vérifie l'en-tête x-signature d'un webhook du prestataire : HMAC-SHA256 du corps, en hexadécimal.
function verifierSignature(corps, entete, secret) {
  if (!entete) throw new Error('Signature de webhook absente');
  const attendu = crypto.createHmac('sha256', secret).update(corps).digest('hex');
  if (attendu !== entete) throw new Error('Signature de webhook invalide');
  return true;
}

module.exports = { verifierSignature };
