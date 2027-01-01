'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneCommande } = require('../src/affichage');

test('la devise de la réponse est affichée', () => {
  assert.equal(ligneCommande({ id: 7, montant: 1250, devise: 'USD' }), 'Commande 7 : 12.50 USD');
  assert.equal(ligneCommande({ id: 8, montant: 300, devise: 'EUR' }), 'Commande 8 : 3.00 EUR');
});
