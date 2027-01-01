'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./aide');

test('le code NOEL est accepté', () => {
  assert.equal(app('promo').codeValide('NOEL'), true);
});

test('un code inconnu est refusé', () => {
  assert.equal(app('promo').codeValide('PAS-UN-CODE'), false);
});
