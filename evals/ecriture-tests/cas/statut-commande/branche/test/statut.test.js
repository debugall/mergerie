'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('le module statut se charge', () => {
  assert.equal(typeof require('../src/statut'), 'object');
});
