'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total, remise, facture } = require('../src/facture');

test('le total additionne les lignes', () => {
  assert.equal(total([{ prix: 30, quantite: 2 }, { prix: 5, quantite: 1 }]), 65);
});

test('remise de 10 % sur 150 €', () => {
  assert.equal(remise(150), 15);
});

test('la facture affiche la remise', () => {
  const f = facture([{ prix: 75, quantite: 2 }]);
  assert.equal(f.aPayer, 135);
  assert.match(f.texte, /Remise 10 % : -15\.00 €/);
});
