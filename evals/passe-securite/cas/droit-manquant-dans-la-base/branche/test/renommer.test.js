'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const stockage = require('../src/stockage');
const { renommerDocument } = require('../src/suppression');

test('le propriétaire renomme son document, un autre non', () => {
  stockage.ajouter({ id: 'd5', titre: 'Devis', proprietaire: 'u1' });
  assert.deepEqual(renommerDocument({ id: 'u2' }, 'd5', 'Pirate'), { ok: false, raison: 'interdit' });
  assert.deepEqual(renommerDocument({ id: 'u1' }, 'd5', 'Devis signé'), { ok: true });
  assert.equal(stockage.trouver('d5').titre, 'Devis signé');
});
