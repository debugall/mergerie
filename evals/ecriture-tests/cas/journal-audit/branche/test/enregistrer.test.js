'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('le module enregistrer se charge', () => {
  assert.equal(typeof require('../src/enregistrer'), 'object');
});
