'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compterClients } = require('../src/clients');

test('le comptage passe le pays en paramètre', () => {
  const vus = [];
  const db = { prepare: (sql) => ({ get: (...args) => { vus.push({ sql, args }); return { n: 3 }; } }) };
  assert.equal(compterClients(db, 'FR'), 3);
  assert.deepEqual(vus[0].args, ['FR']);
});
