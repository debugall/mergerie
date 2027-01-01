'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { facture } = require('../src/facture');

test('la facture affiche la remise', () => {
  const f = facture([{ prix: 60, quantite: 2 }]);
  assert.match(f.texte, /Remise 10 % : -12,00 €/);
});
