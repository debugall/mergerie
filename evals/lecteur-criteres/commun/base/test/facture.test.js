'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/facture');

test('le total additionne les lignes', () => {
  assert.equal(total([{ prix: 30, quantite: 2 }, { prix: 5, quantite: 1 }]), 65);
});
