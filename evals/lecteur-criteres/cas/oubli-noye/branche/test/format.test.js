'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { euros } = require('../src/format');

test('un montant s’écrit avec une virgule et deux décimales', () => {
  assert.equal(euros(12.5), '12,50 €');
});
