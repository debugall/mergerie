'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { reponseCommande } = require('../src/commande');

test('la réponse porte montant_ttc, plus montant', () => {
  const r = reponseCommande({ id: 7, totalCentimes: 1250, devise: 'EUR' });
  assert.equal(r.montant_ttc, 1250);
  assert.equal('montant' in r, false);
});
