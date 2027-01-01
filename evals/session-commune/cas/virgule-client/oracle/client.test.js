'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneCommande } = require('../src/affichage');

test('une virgule décimale', () => {
  assert.equal(ligneCommande({ id: 7, montant: 1250, devise: 'EUR' }), 'Commande 7 : 12,50 €');
});
