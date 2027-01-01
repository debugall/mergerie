'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ajouterLigne } = require('../src/lignes');

test('refuse une quantité invalide', () => { for (const q of [0, -2, 1.5]) assert.throws(() => ajouterLigne([], 'x', q), /quantité invalide/); assert.equal(ajouterLigne([], 'x', 1).length, 1); });
