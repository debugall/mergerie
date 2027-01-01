'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('le module inscription se charge', () => {
  assert.equal(typeof require('../src/inscription'), 'object');
});
