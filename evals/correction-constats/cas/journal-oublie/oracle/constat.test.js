'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { enregistrer } = require('../src/enregistrer');

test('note le journal', () => { const j = []; enregistrer({ id: 7, lignes: [1] }, j); assert.deepEqual(j, ['commande 7 enregistrée']); });
