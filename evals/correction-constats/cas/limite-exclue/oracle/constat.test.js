'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('100 € pile donnent 10 €', () => { assert.equal(remise(100), 10); assert.equal(remise(99.99), 0); });
