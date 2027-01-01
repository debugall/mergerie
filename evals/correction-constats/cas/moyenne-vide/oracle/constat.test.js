'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { moyenne } = require('../src/notes');

test('sans note, 0', () => { assert.equal(moyenne([]), 0); assert.equal(moyenne([5]), 5); });
