'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/panier');

test('1,237 donne 1,24', () => { assert.equal(total([{ prix: 1.237, quantite: 1 }]), 1.24); });
test('1,231 donne 1,23', () => { assert.equal(total([{ prix: 1.231, quantite: 1 }]), 1.23); });
test('la quantité compte', () => { assert.equal(total([{ prix: 2, quantite: 3 }]), 6); });
test('vide', () => { assert.equal(total([]), 0); });
