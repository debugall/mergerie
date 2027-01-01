'use strict';
// La fiche client.

function creerClient({ nom, email }) {
  if (!nom) throw new Error('nom manquant');
  if (!email || !email.includes('@')) throw new Error('email invalide');
  return { nom, email, creeLe: new Date().toISOString().slice(0, 10) };
}

module.exports = { creerClient };
