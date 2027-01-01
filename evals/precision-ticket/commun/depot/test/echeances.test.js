'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { paiementEnTroisFois } = require('../src/paiement/echeances');

test('trois échéances dont la somme fait le total', () => {
  const e = paiementEnTroisFois(10001);
  assert.equal(e.reduce((s, x) => s + x.montant, 0), 10001);
});
