'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { echeanceTexte } = require('../src/echeances');

test('l’échéance est une date au format AAAA-MM-JJ', () => {
  assert.match(echeanceTexte(2027, 3), /^\d{4}-\d{2}-\d{2}$/);
});
