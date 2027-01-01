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

test('un refus marque la facture refusée', async () => {
  const refus = Object.assign(new Error('solde insuffisant'), { code: 'DEBIT_REFUSE' });
  const f = await encaisser({ id: 'F2', client: 'c1', montantCentimes: 900 }, { debiter: async () => { throw refus; } });
  assert.equal(f.statut, 'refusee');
});

test('une panne du prestataire remonte et laisse la facture telle quelle', async () => {
  const facture = { id: 'F3', client: 'c1', montantCentimes: 900, statut: 'a_payer' };
  await assert.rejects(encaisser(facture, { debiter: async () => { throw new Error('délai dépassé'); } }), /délai/);
  assert.equal(facture.statut, 'a_payer');
});
