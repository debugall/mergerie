'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ajouterLigne } = require('../src/lignes');

test('ajoute une ligne', () => { assert.deepEqual(ajouterLigne([], 'x', 2), [{ produit: 'x', quantite: 2 }]); });
