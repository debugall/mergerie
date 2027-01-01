'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('15 % dès 100 €', () => { assert.equal(remise(100), 15); assert.equal(remise(200), 30); assert.equal(remise(99), 0); });
