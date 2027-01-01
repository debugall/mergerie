'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { valider } = require('../src/validation');

test('acquis', () => { assert.throws(() => valider({ lignes: [] }), /commande vide/); assert.throws(() => valider({ lignes: [{ quantite: 1.5 }] }), /quantité invalide/); assert.throws(() => valider({ lignes: [{ quantite: 0 }] }), /quantité invalide/); assert.doesNotThrow(() => valider({ lignes: [{ quantite: 2 }] })); });
