'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const stockage = require('../src/stockage');
const { enregistrerCommande } = require('../src/commandes');

test('une commande enregistrée se retrouve', async () => {
  const r = await enregistrerCommande({ id: 'c1', lignes: [], total: 0 });
  assert.equal(r.ok, true);
  assert.equal(stockage.trouver('c1').type, 'commande');
});
