'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/panier');

test('2 × 3 € font 6 €', () => { assert.equal(total([{ prix: 3, quantite: 2 }]), 6); });
test('vide', () => { assert.equal(total([]), 0); });
