'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('150 € donnent 15 € de remise', () => { assert.equal(remise(150), 15); });
test('50 € ne donnent rien', () => { assert.equal(remise(50), 0); });
test('100 € pile donnent 10 € de remise', () => { assert.equal(remise(100), 10); });
test('99,99 € ne donnent rien', () => { assert.equal(remise(99.99), 0); });
