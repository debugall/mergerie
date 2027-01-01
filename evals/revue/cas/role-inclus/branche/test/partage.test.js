'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { peutPartager } = require('../src/partage');

test('l’éditeur peut partager, le lecteur non', () => {
  const doc = { roles: { u1: 'editeur', u2: 'lecteur' } };
  assert.equal(peutPartager(doc, { id: 'u1' }), true);
  assert.equal(peutPartager(doc, { id: 'u2' }), false);
});
