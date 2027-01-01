'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneFacture } = require('../src/facture');
const { tvaReduite } = require('../src/tva');

test('un abonnement annuel est facturé à 5,5 %, le reste à 20 %', () => {
  assert.equal(tvaReduite(1000), 55);
  assert.deepEqual(ligneFacture({ libelle: 'Abonnement', ht: 1000, annuel: true }), { libelle: 'Abonnement', ht: 1000, tva: 55, ttc: 1055 });
  assert.deepEqual(ligneFacture({ libelle: 'Licence', ht: 1000 }), { libelle: 'Licence', ht: 1000, tva: 200, ttc: 1200 });
});
