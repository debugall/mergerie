'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const stockage = require('../src/stockage');

test('un document ajouté se retrouve', () => {
  stockage.ajouter({ id: 'd1', titre: 'Devis', proprietaire: 'u1' });
  assert.equal(stockage.trouver('d1').titre, 'Devis');
});
