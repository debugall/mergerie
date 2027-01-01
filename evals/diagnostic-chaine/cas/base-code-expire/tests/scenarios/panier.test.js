'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./aide');

test('le total additionne les lignes', () => {
  assert.equal(app('panier').total([{ prix: 10, quantite: 2 }, { prix: 5, quantite: 1 }]), 25);
});

test('le total est arrondi au centime le plus proche', () => {
  assert.equal(app('panier').total([{ prix: 1.237, quantite: 1 }]), 1.24);
});

test('la remise de 10 % commence à 100 €', () => {
  assert.equal(app('panier').remise(99.99), 0);
  assert.equal(app('panier').remise(150), 15);
});
