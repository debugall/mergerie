'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { valider } = require('../src/validation');

test('vide', () => { assert.throws(() => valider({ lignes: [] }), /commande vide/); });
