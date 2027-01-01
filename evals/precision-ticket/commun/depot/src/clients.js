'use strict';
// Les clients : identifiant, nom, pays (code ISO à deux lettres).
const clients = new Map();

function ajouterClient({ id, nom, pays }) {
  clients.set(id, { id, nom, pays: String(pays || 'FR').toUpperCase() });
  return clients.get(id);
}

const client = (id) => clients.get(id) || null;

module.exports = { ajouterClient, client };
