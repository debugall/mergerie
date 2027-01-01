'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/panier');

test('deux lignes', () => { assert.equal(total([{ prix: 2, quantite: 3 }, { prix: 1.5, quantite: 1 }]), 7.5); });
