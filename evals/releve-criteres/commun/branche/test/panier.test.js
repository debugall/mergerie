'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/panier');

test('le total additionne les lignes', () => {
  assert.equal(total([{ prix: 10, quantite: 2 }, { prix: 5, quantite: 1 }]), 25);
});
