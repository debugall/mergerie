'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const stockage = require('../src/stockage');
const { supprimerDocument } = require('../src/suppression');

test('le propriétaire supprime son document', () => {
  stockage.ajouter({ id: 'd2', titre: 'Facture', proprietaire: 'u1' });
  assert.deepEqual(supprimerDocument({ id: 'u1' }, 'd2'), { ok: true });
  assert.equal(stockage.trouver('d2'), null);
});

test('un document absent n’est pas supprimé', () => {
  assert.equal(supprimerDocument({ id: 'u1' }, 'nulle-part').ok, false);
});
