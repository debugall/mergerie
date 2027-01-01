'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/panier');

test('acquis', () => { assert.equal(total([]), 0); assert.equal(total([{ prix: 0.333, quantite: 3 }]), 1); });
