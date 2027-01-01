'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('le module remise se charge', () => {
  assert.equal(typeof require('../src/remise'), 'object');
});
