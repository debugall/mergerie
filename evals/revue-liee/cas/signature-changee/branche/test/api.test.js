'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { versJson, formaterEcheance } = require('../src/api');

test('une facture sérialisée garde son identifiant et son client', () => {
  const j = versJson({ id: 'F1', client: 'c1', montantCentimes: 1250, totalCentimes: 1500 });
  assert.equal(j.id, 'F1');
  assert.equal(j.client, 'c1');
});

test('l’échéance est une date lisible', () => {
  assert.match(formaterEcheance(new Date(Date.UTC(2027, 2, 31)), 'fr'), /2027/);
});
