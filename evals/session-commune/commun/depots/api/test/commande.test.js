'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { reponseCommande } = require('../src/commande');
const { creerCommande } = require('../src/creation');

test('la réponse porte l’identifiant et la devise', () => {
  const r = reponseCommande({ id: 7, totalCentimes: 1250, devise: 'EUR' });
  assert.equal(r.id, 7);
  assert.equal(r.devise, 'EUR');
});

test('une commande valide est créée', () => {
  assert.equal(creerCommande({ montant: 1250 }).status, 201);
});
