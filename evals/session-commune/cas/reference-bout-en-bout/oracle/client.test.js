'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneCommande } = require('../src/affichage');

test('la référence s’affiche entre crochets, et son absence ne change rien', () => {
  assert.equal(ligneCommande({ id: 7, montant: 1250, devise: 'EUR', reference: 'REF-1' }), 'Commande 7 [REF-1] : 12.50 €');
  assert.equal(ligneCommande({ id: 7, montant: 1250, devise: 'EUR' }), 'Commande 7 : 12.50 €');
});
