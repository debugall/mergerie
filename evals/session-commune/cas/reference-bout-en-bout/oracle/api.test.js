'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { creerCommande } = require('../src/creation');
const { reponseCommande } = require('../src/commande');

test('la référence saisie à la création ressort dans la réponse', () => {
  const { commande } = creerCommande({ montant: 1250, reference: 'REF-1' });
  assert.equal(reponseCommande(commande).reference, 'REF-1');
});
