'use strict';
// Le stockage des documents : une table en mémoire, remplacée en production par la base.
const documents = new Map();

function ajouter(doc) {
  documents.set(doc.id, { ...doc });
  return documents.get(doc.id);
}

function trouver(id) {
  return documents.get(id) || null;
}

function retirer(id) {
  return documents.delete(id);
}

async function ecrire(doc) {
  if (!doc || !doc.id) throw new Error('document sans identifiant');
  documents.set(doc.id, { ...doc });
}

module.exports = { ajouter, trouver, retirer, ecrire, documents };
