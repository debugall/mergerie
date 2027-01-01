'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { totalPanier } = require('../src/panier');

test('renommé', () => { assert.equal(totalPanier([{ prix: 2, quantite: 3 }]), 6); });
