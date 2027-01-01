'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneCommande } = require('../src/affichage');

test('le client lit montant_ttc', () => {
  assert.equal(ligneCommande({ id: 7, montant_ttc: 1250, devise: 'EUR' }), 'Commande 7 : 12.50 €');
});
