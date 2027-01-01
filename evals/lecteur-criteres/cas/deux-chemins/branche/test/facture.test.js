'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { facture } = require('../src/facture');

test('la facture applique la remise au montant à payer', () => {
  const f = facture([{ prix: 60, quantite: 2 }]);
  assert.equal(f.aPayer, 108);
});
