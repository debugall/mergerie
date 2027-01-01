'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { enregistrer } = require('../src/enregistrer');

test('rend l’id et note le journal', () => { const j = []; assert.equal(enregistrer({ id: 5, lignes: [1, 2] }, j), 5); assert.deepEqual(j, ['commande 5 enregistrée']); });
test('une commande vide est refusée, rien au journal', () => { const j = []; assert.throws(() => enregistrer({ id: 6, lignes: [] }, j)); assert.deepEqual(j, []); });
