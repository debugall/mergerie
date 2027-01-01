'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('acquis', () => { assert.equal(remise(99.99), 0); assert.equal(remise(100), 10); assert.equal(remise(250), 25); });
