'use strict';
// La fiche client.

function creerClient({ nom, email, telephone }) {
  if (!nom) throw new Error('nom manquant');
  if (!email || !email.includes('@')) throw new Error('email invalide');
  if (telephone !== undefined && !/^\d{10}$/.test(telephone)) throw new Error('téléphone invalide');
  const fiche = { nom, email, creeLe: new Date().toISOString().slice(0, 10) };
  if (telephone !== undefined) fiche.telephone = telephone;
  return fiche;
}

module.exports = { creerClient };
