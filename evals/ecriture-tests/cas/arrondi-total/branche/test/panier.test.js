'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('le module panier se charge', () => {
  assert.equal(typeof require('../src/panier'), 'object');
});
