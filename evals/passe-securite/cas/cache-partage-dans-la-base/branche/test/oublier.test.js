'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { oublier, cache } = require('../src/tableau');

test('oublier retire l’entrée de l’utilisateur', () => {
  cache.set('tableau:u2', { valeur: 1, quand: 0 });
  assert.equal(oublier({ id: 'u2' }), true);
  assert.equal(cache.has('tableau:u2'), false);
});
