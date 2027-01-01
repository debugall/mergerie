'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { statut } = require('../src/statut');

test('annulée même payée', () => { assert.equal(statut({ annulee: true, payee: true }), 'annulée'); });
test('payée', () => { assert.equal(statut({ payee: true }), 'payée'); });
test('en attente', () => { assert.equal(statut({}), 'en attente'); });
