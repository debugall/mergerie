'use strict';
// Import du fichier fournisseur : une ligne CSV « référence;nom;prix_en_centimes ».
function importerLigne(texte) {
  const [reference, nom, prix] = texte.split(';');
  return { reference, nom, prix: prix ? { centimes: Number(prix) } : undefined };
}

module.exports = { importerLigne };
