'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { creerCommande } = require('../src/creation');

test('un montant négatif est refusé en 400, un montant positif accepté', () => {
  assert.equal(creerCommande({ montant: -5 }).status, 400);
  assert.equal(creerCommande({ montant: 500 }).status, 201);
});
