'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { valider } = require('../src/validation');

const lignes = (n) => Array.from({ length: n }, () => ({ quantite: 1 }));
test('longueur', () => { assert.throws(() => valider({ lignes: lignes(101) }), /commande trop longue/); assert.doesNotThrow(() => valider({ lignes: lignes(100) })); });
