'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneFacture } = require('../src/facture');
const { exportCsv } = require('../src/export');

test('une ligne au taux normal', () => {
  assert.deepEqual(ligneFacture({ libelle: 'Licence', ht: 1000 }), { libelle: 'Licence', ht: 1000, tva: 200, ttc: 1200 });
});

test('l’export met une ligne par ligne de facture', () => {
  assert.equal(exportCsv([{ libelle: 'A', ht: 1, tva: 0, ttc: 1 }, { libelle: 'B', ht: 2, tva: 0, ttc: 2 }]).split('\n').length, 2);
});

test('un abonnement annuel est au taux réduit', () => {
  assert.deepEqual(ligneFacture({ libelle: 'Abonnement', ht: 1000, annuel: true }), { libelle: 'Abonnement', ht: 1000, tva: 100, ttc: 1100 });
});
