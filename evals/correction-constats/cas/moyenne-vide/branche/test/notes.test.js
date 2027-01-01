'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { moyenne } = require('../src/notes');

test('la moyenne de 2 et 4 vaut 3', () => { assert.equal(moyenne([2, 4]), 3); });
