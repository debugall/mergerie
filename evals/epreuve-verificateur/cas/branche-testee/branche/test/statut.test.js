'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { statut } = require('../src/statut');

test('une commande payée', () => { assert.equal(statut({ payee: true }), 'payée'); });
test('une commande en attente', () => { assert.equal(statut({}), 'en attente'); });
test('une commande annulée, même payée', () => { assert.equal(statut({ annulee: true, payee: true }), 'annulée'); });
