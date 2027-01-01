'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rapport = require('../src/rapport');

test('la fonction s’appelle totalCentimes, plus total', () => {
  assert.equal(typeof rapport.totalCentimes, 'function');
  assert.equal('total' in rapport, false);
  assert.equal(rapport.totalCentimes([{ montant: 100 }, { montant: 250 }]), 350);
});
