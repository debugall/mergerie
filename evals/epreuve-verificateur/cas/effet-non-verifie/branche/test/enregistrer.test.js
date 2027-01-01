'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { enregistrer } = require('../src/enregistrer');

test('rend l’identifiant', () => { assert.equal(enregistrer({ id: 3, lignes: [1] }, []), 3); });
test('refuse une commande vide', () => { assert.throws(() => enregistrer({ id: 4, lignes: [] }, [])); });
