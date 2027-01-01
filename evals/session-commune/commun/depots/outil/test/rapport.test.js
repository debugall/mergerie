'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/rapport');

test('le total additionne les montants de l’export', () => {
  assert.equal(total([{ montant: 100 }, { montant: 250 }]), 350);
});
