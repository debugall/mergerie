'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { enregistrer } = require('../src/enregistrer');

test('rend l’identifiant', () => { assert.equal(enregistrer({ id: 7, lignes: [1] }, []), 7); });
test('refuse une commande vide', () => { assert.throws(() => enregistrer({ id: 8, lignes: [] }, [])); });
