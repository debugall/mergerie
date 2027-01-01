'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageApresConnexion } = require('../src/connexion');

test('retour à la page demandée', () => {
  assert.equal(pageApresConnexion({ query: { suite: '/documents/42' } }), '/documents/42');
});

test('sans page demandée, la liste des documents', () => {
  assert.equal(pageApresConnexion({ query: {} }), '/documents');
});
