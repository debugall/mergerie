'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('remise de 10 % dès 100 €', () => {
  assert.equal(remise(100), 10);
  assert.equal(remise(250), 25);
});

test('pas de remise sous 100 €', () => {
  assert.equal(remise(99.99), 0);
});
