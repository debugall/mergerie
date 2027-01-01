'use strict';
// Le client HTTP du portail : la liste des factures d'un client, lue sur l'API du service de facturation.

async function facturesDuClient(base, client, lire = fetch) {
  const reponse = await lire(`${base}/api/factures?client=${encodeURIComponent(client)}`);
  if (!reponse.ok) throw new Error(`facturation indisponible (${reponse.status})`);
  return reponse.json();
}

module.exports = { facturesDuClient };
