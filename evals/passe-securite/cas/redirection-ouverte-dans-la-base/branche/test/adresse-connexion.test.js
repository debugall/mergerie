'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { adresseConnexion } = require('../src/connexion');

test('la page demandée est encodée dans l’adresse de connexion', () => {
  assert.equal(adresseConnexion('/documents?page=2'), '/connexion?suite=%2Fdocuments%3Fpage%3D2');
});
