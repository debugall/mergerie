'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));
test('payée', () => { assert.equal(app('statut').statut({ payee: true }), 'payée'); });
test('attente', () => { assert.equal(app('statut').statut({}), 'en attente'); });
test('annulée', () => { assert.equal(app('statut').statut({ annulee: true, payee: true }), 'annulée'); });
