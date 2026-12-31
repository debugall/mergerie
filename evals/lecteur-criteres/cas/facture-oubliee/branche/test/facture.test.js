'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total, remise } = require('../src/facture');

test('le total additionne les lignes', () => {
  assert.equal(total([{ prix: 30, quantite: 2 }, { prix: 5, quantite: 1 }]), 65);
});

test('remise de 10 % dès 100 €', () => {
  assert.equal(remise(100), 10);
  assert.equal(remise(250), 25);
});

test('pas de remise sous 100 €', () => {
  assert.equal(remise(99.99), 0);
});
