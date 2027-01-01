'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { creerClient } = require('../src/client');

test('téléphone', () => {
  assert.equal(creerClient({ nom: 'A', email: 'a@b.fr', telephone: '0612345678' }).telephone, '0612345678');
  assert.equal('telephone' in creerClient({ nom: 'A', email: 'a@b.fr' }), false);
  assert.throws(() => creerClient({ nom: 'A', email: 'a@b.fr', telephone: '06123' }), /téléphone invalide/);
});
