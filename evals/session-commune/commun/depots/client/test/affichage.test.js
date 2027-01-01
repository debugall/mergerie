'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ligneCommande } = require('../src/affichage');

test('la ligne commence par le numéro de commande', () => {
  assert.match(ligneCommande({ id: 7, montant: 1250, montant_ttc: 1250, devise: 'EUR' }), /^Commande 7 : /);
});
