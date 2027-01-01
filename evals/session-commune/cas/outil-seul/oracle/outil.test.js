'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total } = require('../src/rapport');

test('les écritures annulées ne comptent pas', () => {
  assert.equal(total([{ montant: 100 }, { montant: 250, annulee: true }, { montant: 50 }]), 150);
});
