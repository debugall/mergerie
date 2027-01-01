'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chercherClients } = require('../src/clients');

test('la recherche passe le nom à la requête', () => {
  const vus = [];
  const db = { prepare: (sql) => ({ all: (...args) => { vus.push({ sql, args }); return [{ id: 1, nom: 'Durand' }]; } }) };
  assert.equal(chercherClients(db, 'Dur').length, 1);
  assert.equal(vus.length, 1);
});
