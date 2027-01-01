'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { trierParPrix } = require('../src/tri');

test('du moins cher au plus cher', () => { assert.deepEqual(trierParPrix([{ prix: 3 }, { prix: 1 }]).map((p) => p.prix), [1, 3]); });
