'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encaisser } = require('../src/reglements');

test('un débit accepté marque la facture payée', async () => {
  const debits = [];
  const prestataire = { debiter: async (client, montant) => { debits.push([client, montant]); } };
  const f = await encaisser({ id: 'F1', client: 'c1', montantCentimes: 1250 }, prestataire);
  assert.equal(f.statut, 'payee');
  assert.deepEqual(debits, [['c1', 1250]]);
});
