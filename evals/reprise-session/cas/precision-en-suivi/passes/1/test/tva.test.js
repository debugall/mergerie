'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tvaReduite } = require('../src/tva');

test('la TVA réduite d’un abonnement annuel', () => {
  assert.equal(tvaReduite(1000), 100);
});
