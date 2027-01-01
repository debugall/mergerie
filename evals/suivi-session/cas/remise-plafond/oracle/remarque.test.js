'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('plafond', () => { assert.equal(remise(1000), 50); assert.equal(remise(500), 50); assert.equal(remise(499), 49.9); });
